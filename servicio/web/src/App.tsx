import { useEffect, useState } from "react";
import { api, sessionEvents } from "./api";
import { Login } from "./Login";
import { Shell } from "./Shell";
import { useTheme } from "./theme";

type Session = { authenticated: boolean; passwordSet: boolean };

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useTheme();

  useEffect(() => {
    api<Session>("/api/session").then(setSession, (e: Error) => setError(e.message));
    const expired = () => setSession((s) => (s ? { ...s, authenticated: false } : s));
    sessionEvents.addEventListener("expired", expired);
    return () => sessionEvents.removeEventListener("expired", expired);
  }, []);

  if (error) return <p className="boot-error">No se puede hablar con el servicio: {error}</p>;
  if (!session) return null;
  if (!session.authenticated) return <Login passwordSet={session.passwordSet} onLogin={() => setSession({ authenticated: true, passwordSet: true })} />;
  return <Shell onLogout={() => setSession({ authenticated: false, passwordSet: true })} theme={theme} setTheme={setTheme} />;
}
