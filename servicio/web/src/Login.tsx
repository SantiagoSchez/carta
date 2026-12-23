import { useState, type FormEvent } from "react";
import { api } from "./api";

export function Login({ passwordSet, onLogin }: { passwordSet: boolean; onLogin: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/login", { method: "POST", body: { password } });
      onLogin();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form onSubmit={submit} className="login-form">
        <h1>Carta</h1>
        {passwordSet ? (
          <>
            <label htmlFor="password">Contraseña</label>
            <input id="password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" className="primary" disabled={busy || !password}>
              {busy ? "Entrando…" : "Entrar"}
            </button>
          </>
        ) : (
          <p>
            Aún no hay contraseña. Fíjala con la API de administración: <code>PUT /api/auth/password</code> con el token de administración.
          </p>
        )}
      </form>
    </main>
  );
}
