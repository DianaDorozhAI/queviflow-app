import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { auth, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { isEmbedded } from "../lib/embed";
import { LangSwitcher, useLang, useT } from "../lib/i18n";
import { AuthFlowGraphic } from "../components/AuthFlowGraphic";
import { GitHubSignIn } from "../components/GitHubSignIn";
import { WorkspaceBrand } from "../components/WorkspaceBrand";
import { DesktopUpdates } from "../components/DesktopUpdates";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import "./auth-page.css";

type Mode = "login" | "signup";
const modes: Mode[] = ["login", "signup"];

const cyrillic = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя";
const latin = ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya"];

function workspaceSlug(name: string) {
  return name.toLowerCase()
    .replace(/[а-яё]/g, (letter) => latin[cyrillic.indexOf(letter)])
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

export function AuthPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { login } = useAuth();
  const t = useT();
  const { lang } = useLang();
  const ru = lang === "ru";
  const embedded = isEmbedded();
  const desktop = import.meta.env.MODE === "desktop";

  const mode = searchParams.get("mode") === "signup" ? "signup" : "login";
  const signingUp = mode === "signup";
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Login fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Signup-only fields
  const [workspaceName, setWorkspaceName] = useState("");
  const [editedSlug, setEditedSlug] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const slug = editedSlug ?? workspaceSlug(workspaceName);

  function chooseMode(next: Mode) {
    const updated = new URLSearchParams(searchParams);
    if (next === "signup") updated.set("mode", next);
    else updated.delete("mode");
    setSearchParams(updated, { replace: true });
    setError(null);
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (!signingUp) {
        const resp = await auth.login({ email: email.trim(), password });
        await login(resp.access_token);
      } else {
        const resp = await auth.signup({
          workspace_name: workspaceName.trim(),
          slug,
          email: email.trim(),
          password,
          display_name: displayName.trim(),
        });
        await login(resp.access_token);
      }
      navigate("/board");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && !signingUp) {
        setError(ru ? "Проверьте адрес почты и\u00a0пароль." : "Check your email and password.");
      } else if (err instanceof ApiError && err.status === 409 && signingUp) {
        setError(ru ? "Этот адрес уже занят. Выберите другой адрес пространства." : "That workspace address is taken. Choose another one.");
      } else if (err instanceof ApiError && err.status === 422) {
        setError(signingUp
          ? ru ? "Проверьте имя, адрес пространства, почту и пароль." : "Check your name, workspace address, email, and password."
          : ru ? "Проверьте адрес почты и пароль." : "Check your email and password.");
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof TypeError) {
        setError(ru ? "Сервер QueviFlow недоступен. Попробуйте ещё раз." : "QueviFlow is unreachable. Try again.");
      } else {
        setError(t("auth.unexpectedError"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="qf-auth-page" data-embedded={embedded || undefined}>
      {!embedded && (
        <header className="qf-auth-header">
          <Link
            to={desktop ? "/auth" : "/landing"}
            className="qf-auth-brand"
            aria-label={desktop ? "QueviFlow" : ru ? "На главную QueviFlow" : "QueviFlow home"}
          >
            <WorkspaceBrand light />
          </Link>
          <div className="qf-auth-header-actions">
            {desktop && <DesktopUpdates />}
            {!desktop && (
              <Link to="/landing" className="qf-auth-back">
                {ru ? "О продукте" : "About QueviFlow"}<span aria-hidden="true">↗</span>
              </Link>
            )}
            <LangSwitcher />
          </div>
        </header>
      )}
      <main className="qf-auth-layout">
        {!embedded && (
          <aside className="qf-auth-preview">
            <p className="qf-auth-preview-title">
              {ru ? "Рабочее пространство для людей и ИИ‑агентов" : "A workspace for people and AI agents"}
            </p>
            <AuthFlowGraphic replayLabel={ru ? "Повторить анимацию" : "Replay animation"} />
          </aside>
        )}

        <section className="qf-auth-panel" aria-labelledby="queflow-auth-title">
          <div className="qf-auth-content">
          <div className="qf-auth-modes" role="group" aria-label={ru ? "Вход и\u00a0регистрация" : "Sign in or sign up"}>
            {modes.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={mode === item}
                disabled={submitting}
                onClick={() => chooseMode(item)}
              >
                {item === "login" ? t("auth.signIn") : t("auth.createWorkspace")}
              </button>
            ))}
          </div>

        <form onSubmit={handleSubmit} aria-busy={submitting}>
          <h1 id="queflow-auth-title" className="qf-auth-title">
            {signingUp ? (ru ? "Новое рабочее пространство" : "New workspace") : (ru ? "Вход в QueviFlow" : "Sign in to QueviFlow")}
          </h1>
          <div className="qf-auth-fields">
            {signingUp && (
              <>
                <Input
                  label={t("auth.workspaceName")}
                  type="text"
                  required
                  placeholder={ru ? "Например, Команда" : "Example: Product team"}
                  maxLength={200}
                  autoComplete="organization"
                  value={workspaceName}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                />
                <Input
                  label={ru ? "Адрес пространства" : "Workspace address"}
                  type="text"
                  required
                  placeholder="product-team"
                  pattern="[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?"
                  maxLength={64}
                  autoCapitalize="none"
                  spellCheck={false}
                  title={ru ? "Строчные латинские буквы, цифры и\u00a0дефисы" : "Lowercase letters, digits and hyphens"}
                  value={slug}
                  onChange={(e) => setEditedSlug(e.target.value.toLowerCase())}
                />
                <Input
                  label={t("auth.displayName")}
                  type="text"
                  required
                  maxLength={200}
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </>
            )}

            <Input
              label={t("auth.email")}
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Input
              id="auth-password"
              label={t("auth.password")}
              type="password"
              required
              autoComplete={signingUp ? "new-password" : "current-password"}
              minLength={signingUp ? 8 : undefined}
              maxLength={200}
              aria-describedby={signingUp ? "queflow-password-hint" : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {signingUp && (
              <p id="queflow-password-hint" className="qf-auth-hint">
                {ru ? "Минимум 8 символов." : "Use at least 8 characters."}
              </p>
            )}

            {error && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600" role="alert">
                {error}
              </p>
            )}

            <Button type="submit" loading={submitting} size="lg" className="qf-auth-submit">
              {signingUp ? t("auth.createWorkspace") : t("auth.signIn")}
              <span aria-hidden="true">↗</span>
            </Button>
          </div>
        </form>
        <GitHubSignIn disabled={submitting} onLogin={async (token) => {
          await login(token);
          navigate("/board");
        }} />
          </div>
        </section>
      </main>
    </div>
  );
}
