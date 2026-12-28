import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileSecretStore } from "../src/secrets.js";
import { actionTask, mailOrigin, messageUrl, parseActions, parseMessageUrl, TaskBody, Twb, TWB_TOKEN_KEY } from "../src/twb.js";
import { HttpError } from "../src/web.js";

interface Call {
  url: string;
  method: string;
  auth: string | null;
  body: unknown;
}

/** Un twb de mentira: responde lo que diga `answer` y apunta cada llamada. */
function fakeTwb(answer: (c: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = { url: String(input), method: init?.method ?? "GET", auth: headers.get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const { status, body } = answer(call);
    return new Response(body === undefined ? "" : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, fetchFn };
}

let dir: string;
let secrets: FileSecretStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mail-twb-"));
  secrets = new FileSecretStore(dir);
  process.env.MAIL_TWB_URL = "https://twb.example.com/";
  process.env.MAIL_PUBLIC_URL = "https://mail.example.com";
  delete process.env.MAIL_TWB_TOKEN;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.MAIL_TWB_URL;
  delete process.env.MAIL_PUBLIC_URL;
});

describe("twb: direcciones de un correo", () => {
  it("lleva el id y el Message-ID sin <>, y se lee de vuelta", () => {
    const url = messageUrl("abc_-1", "<x.1@example.com>");
    expect(url).toBe("https://mail.example.com/?m=abc_-1&mid=x.1%40example.com");
    expect(parseMessageUrl(url)).toEqual({ id: "abc_-1", messageId: "x.1@example.com" });
  });

  it("sin Message-ID lleva solo el id; algo que no es una dirección de correo da null", () => {
    expect(parseMessageUrl(messageUrl("abc", null))).toEqual({ id: "abc" });
    expect(parseMessageUrl("no es una url")).toBeNull();
    expect(parseMessageUrl("https://mail.example.com/?view=inbox")).toBeNull();
  });

  it("el origen pone la cuenta en minúsculas y un asunto vacío como «(sin asunto)»", () => {
    expect(mailOrigin("abc", { messageId: "<m@x>", subject: "  " }, "Ana@Example.com")).toEqual({
      kind: "mail",
      account: "ana@example.com",
      messageId: "m@x",
      title: "(sin asunto)",
      url: "https://mail.example.com/?m=abc&mid=m%40x",
    });
    expect(() => mailOrigin("abc", { messageId: null, subject: "Hola" }, "a@x.com")).toThrow(/Message-ID/);
  });
});

describe("twb: el token", () => {
  it("sin token, el estado lo dice sin llamar a twb", async () => {
    const twb = fakeTwb(() => ({ status: 200, body: { ok: true, access: "write" } }));
    expect(await new Twb(secrets, twb.fetchFn).status()).toEqual({ configured: false, url: "https://twb.example.com" });
    expect(twb.calls).toHaveLength(0);
  });

  it("guarda un token de escritura después de probarlo", async () => {
    const twb = fakeTwb(() => ({ status: 200, body: { ok: true, access: "write" } }));
    const status = await new Twb(secrets, twb.fetchFn).setToken("  twbt_bueno ");
    expect(status).toEqual({ configured: true, url: "https://twb.example.com", access: "write" });
    expect(secrets.get(TWB_TOKEN_KEY)).toBe("twbt_bueno");
    expect(twb.calls[0]).toMatchObject({ url: "https://twb.example.com/api/ext/ping", auth: "Bearer twbt_bueno" });
  });

  it("no guarda uno de solo lectura ni uno que twb rechaza", async () => {
    const read = fakeTwb(() => ({ status: 200, body: { ok: true, access: "read" } }));
    await expect(new Twb(secrets, read.fetchFn).setToken("twbt_lectura")).rejects.toThrow(/solo lectura/);
    const wrong = fakeTwb(() => ({ status: 401, body: { error: "Token inválido" } }));
    const err = await new Twb(secrets, wrong.fetchFn).setToken("twbt_malo").catch((e: HttpError) => e);
    // Un 401 de twb no puede llegar a la PWA como 401: lo tomaría por su sesión caducada.
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(502);
    expect(secrets.get(TWB_TOKEN_KEY)).toBeUndefined();
  });

  it("si twb no responde, el estado trae el error", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const down = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    const status = await new Twb(secrets, down).status();
    expect(status.configured).toBe(true);
    expect(status.error).toMatch(/no responde.*ECONNREFUSED/);
  });
});

describe("twb: tareas", () => {
  const body: TaskBody = { id: "abc", host: "linux-box", folder: "~/Projects", sub: "my-app", prompt: "Revisa el correo {url} y contesta", run: "queue" };
  const origin = { kind: "mail" as const, account: "a@x.com", messageId: "m@x", title: "Hola", url: "https://mail.example.com/?m=abc&mid=m%40x" };

  it("manda el origen, el destino y el prompt con la dirección del correo", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({ status: 200, body: { task: { id: "t1", column: "inbox" }, place: 2 } }));
    expect(await new Twb(secrets, twb.fetchFn).addTask(origin, body)).toEqual({ place: 2, followed: undefined, task: { column: "inbox", window: undefined, error: undefined, warnings: [] } });
    expect(twb.calls[0]).toMatchObject({
      url: "https://twb.example.com/api/ext/tasks",
      method: "POST",
      body: { origin, host: "linux-box", target: { folder: "~/Projects", sub: "my-app" }, prompt: `Revisa el correo ${origin.url} y contesta`, run: "queue" },
    });
  });

  it("manda el agente, el worktree con su rama base y saltar permisos, y devuelve la ventana y los avisos", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({ status: 200, body: { task: { id: "t1", column: "doing", window: { space: "my-app", windowName: "feature/hola", session: "s" }, warnings: ["Ojo"] } } }));
    const r = await new Twb(secrets, twb.fetchFn).addTask(origin, { ...body, prompt: "", agent: "agy", skipPermissions: true, worktree: "feature/hola", base: "main", run: "now" });
    expect(r.task).toEqual({ column: "doing", window: { space: "my-app", windowName: "feature/hola" }, error: undefined, warnings: ["Ojo"] });
    expect(twb.calls[0]?.body).toMatchObject({ prompt: "", agent: "agy", skipPermissions: true, worktree: "feature/hola", base: "main", run: "now" });
  });

  it("sin worktree no manda la rama base", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({ status: 200, body: { task: { column: "inbox", warnings: [] }, place: 1 } }));
    await new Twb(secrets, twb.fetchFn).addTask(origin, { ...body, base: "main" });
    expect(twb.calls[0]?.body).not.toHaveProperty("base");
  });

  it("valida la petición como twb: sin prompt solo con worktree, y nombres de worktree válidos", () => {
    expect(TaskBody.safeParse({ ...body, prompt: " " }).success).toBe(false);
    expect(TaskBody.safeParse({ ...body, prompt: "", worktree: "feature/1-x" }).success).toBe(true);
    for (const bad of ["-x", "a b", "a/../b", "x".repeat(65)]) expect(TaskBody.safeParse({ ...body, worktree: bad }).success).toBe(false);
  });

  it("a una carpeta temporal manda { temp: true }, sin worktree ni rama base", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({ status: 200, body: { task: { column: "inbox", warnings: [] }, place: 1 } }));
    await new Twb(secrets, twb.fetchFn).addTask(origin, { id: "abc", host: "linux-box", temp: true, prompt: "Revisa {url}", worktree: "feature/x", base: "main", run: "queue" });
    expect(twb.calls[0]?.body).toMatchObject({ target: { temp: true }, prompt: `Revisa ${origin.url}` });
    expect(twb.calls[0]?.body).not.toHaveProperty("worktree");
    expect(twb.calls[0]?.body).not.toHaveProperty("base");
  });

  it("valida el destino: carpeta o temporal, y en la temporal el prompt es obligatorio", () => {
    const { folder: _f, sub: _s, ...noFolder } = body;
    expect(TaskBody.safeParse(noFolder).success).toBe(false);
    expect(TaskBody.safeParse({ ...noFolder, temp: true }).success).toBe(true);
    expect(TaskBody.safeParse({ ...noFolder, temp: true, prompt: "", worktree: "feature/x" }).success).toBe(false);
  });

  it("pide las ramas de la carpeta", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({ status: 200, body: { repo: true, branches: ["main", "dev"], base: "main" } }));
    expect(await new Twb(secrets, twb.fetchFn).branches("h1", "~/Projects", "my-app")).toEqual({ repo: true, branches: ["main", "dev"], base: "main" });
    expect(twb.calls[0]?.url).toBe("https://twb.example.com/api/ext/branches?host=h1&folder=%7E%2FProjects&sub=my-app");
  });

  it("pasa tal cual el 409 de una tarea repetida", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({ status: 409, body: { error: "Ese correo ya tiene una tarea en el Inbox" } }));
    const err = await new Twb(secrets, twb.fetchFn).addTask(origin, body).catch((e: HttpError) => e);
    expect(err).toMatchObject({ status: 409, message: "Ese correo ya tiene una tarea en el Inbox" });
  });

  it("sin token no llama a twb", async () => {
    const twb = fakeTwb(() => ({ status: 200 }));
    await expect(new Twb(secrets, twb.fetchFn).targets()).rejects.toThrow(/Falta el token/);
    expect(twb.calls).toHaveLength(0);
  });

  it("las máquinas llegan con sus carpetas, su agente, su carga y los nombres de sus espacios abiertos", async () => {
    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({
      status: 200,
      body: { tempTasks: true, hosts: [{ id: "h1", name: "linux-box", status: "online", agent: "claude", running: 2, limit: 4, spaces: [{ id: "s", name: "x", windows: 1 }], folders: [{ name: "Projects", path: "~/Projects", subfolders: true, missing: false, children: ["my-app"] }] }] },
    }));
    expect(await new Twb(secrets, twb.fetchFn).targets()).toEqual({
      tempTasks: true,
      hosts: [{ id: "h1", name: "linux-box", status: "online", error: undefined, foldersError: undefined, spaces: ["x"], agent: "claude", running: 2, limit: 4, folders: [{ name: "Projects", path: "~/Projects", subfolders: true, missing: false, children: ["my-app"] }] }],
    });
  });
});

describe("twb: botones de la barra", () => {
  it("da id a los nuevos, conserva los que tienen y limpia el destino", () => {
    const list = parseActions([
      { id: "resumen", name: " Resúmemelo ", host: "h1", temp: true, folder: "~/x", prompt: "Resume {url}", skipPermissions: true, askContext: true },
      { name: "Al proyecto", host: "h2", folder: "~/Projects", sub: "my-app", temp: false, prompt: "Mira {url}", agent: "agy", run: "queue" },
    ]);
    expect(list[0]).toEqual({
      id: "resumen",
      name: "Resúmemelo",
      host: "h1",
      temp: true,
      folder: undefined,
      sub: undefined,
      prompt: "Resume {url}",
      skipPermissions: true,
      askContext: true,
      run: "now",
    });
    expect(list[1]).toMatchObject({ name: "Al proyecto", folder: "~/Projects", sub: "my-app", temp: undefined, agent: "agy", run: "queue", skipPermissions: false, askContext: false });
    expect(list[1]!.id).toMatch(/^[a-z0-9-]+$/);
  });

  it("rechaza un botón sin nombre, sin prompt o sin destino, diciendo cuál", () => {
    expect(() => parseActions([{ name: "", host: "h", temp: true, prompt: "p" }])).toThrow(/Botón 1: Falta el nombre/);
    expect(() => parseActions([{ name: "a", host: "h", temp: true, prompt: "p" }, { name: "b", host: "h", prompt: "p" }])).toThrow(/Botón 2: Falta la carpeta/);
    expect(() => parseActions([{ name: "a", host: "h", temp: true, prompt: " " }])).toThrow(/Falta el prompt/);
  });

  it("dos botones con el mismo id: el segundo recibe otro", () => {
    const [a, b] = parseActions([{ id: "x", name: "a", host: "h", temp: true, prompt: "p" }, { id: "x", name: "b", host: "h", temp: true, prompt: "p" }]);
    expect(a!.id).toBe("x");
    expect(b!.id).not.toBe("x");
  });

  it("la tarea de un botón es una petición válida, a una temporal o a una carpeta", () => {
    const [temp, folder] = parseActions([
      { name: "a", host: "h1", temp: true, prompt: "Resume {url}", skipPermissions: true },
      { name: "b", host: "h2", folder: "~/P", sub: "app", prompt: "Mira {url}", agent: "claude", run: "queue" },
    ]);
    expect(actionTask(temp!, "abc")).toEqual({ id: "abc", host: "h1", temp: true, prompt: "Resume {url}", skipPermissions: true, run: "now" });
    expect(actionTask(folder!, "abc")).toEqual({ id: "abc", host: "h2", folder: "~/P", sub: "app", prompt: "Mira {url}", agent: "claude", skipPermissions: false, run: "queue" });
    expect(TaskBody.safeParse(actionTask(temp!, "abc")).success).toBe(true);
  });

  it("añade contexto adicional al prompt si el usuario escribe algo, y deja igual el prompt si viene vacío", async () => {
    const [draft] = parseActions([{ name: "Borrador", host: "h1", temp: true, prompt: "Prepara un borrador para {url}", askContext: true }]);
    expect(actionTask(draft!, "abc", "   ").prompt).toBe("Prepara un borrador para {url}");
    const withCtx = actionTask(draft!, "abc", "  dile que no hace falta que me ocupe yo  ");
    expect(withCtx.prompt).toBe("Prepara un borrador para {url}\n\nContexto adicional:\ndile que no hace falta que me ocupe yo");
    expect(TaskBody.safeParse(withCtx).success).toBe(true);

    secrets.set(TWB_TOKEN_KEY, "twbt_x");
    const twb = fakeTwb(() => ({ status: 200, body: { task: { column: "doing", warnings: [] } } }));
    const origin = { kind: "mail" as const, account: "a@x.com", messageId: "m@x", title: "Hola", url: "https://mail.example.com/?m=abc&mid=m%40x" };
    await new Twb(secrets, twb.fetchFn).addTask(origin, withCtx);
    expect(twb.calls[0]?.body).toMatchObject({
      prompt: `Prepara un borrador para ${origin.url}\n\nContexto adicional:\ndile que no hace falta que me ocupe yo`,
    });

    expect(() => actionTask(draft!, "abc", "x".repeat(20_000))).toThrow(/20 000 caracteres/);
  });
});
