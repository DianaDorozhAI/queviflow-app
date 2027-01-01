import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { taskGitHub } from "../lib/api";
import { useAuth } from "../lib/auth";
import { gitHubCopy } from "../lib/gitHubCopy";
import { LangSwitcher, useLang, useT } from "../lib/i18n";
import { qk } from "../lib/queryKeys";
import { Button } from "./ui/Button";
import { WorkspaceBrand } from "./WorkspaceBrand";
import { DesktopUpdates } from "./DesktopUpdates";

const pages = [
  ["/board", "nav.board"],
  ["/context", "nav.context"],
  ["/timeline", "nav.timeline"],
  ["/journal", "nav.journal"],
  ["/agents", "nav.agents"],
] as const;

function WorkspacePlan({ memberId }: { memberId: string }) {
  const { lang } = useLang();
  const ru = lang === "ru";
  const queryClient = useQueryClient();
  const queryKey = qk.githubConnection(memberId);
  const status = useQuery({ queryKey, queryFn: taskGitHub.connection, refetchInterval: 60_000 });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const activation = useMutation({
    mutationFn: () => taskGitHub.activate(email.trim(), code.trim()),
    onSuccess: (plan) => {
      queryClient.setQueryData(queryKey, plan);
      void queryClient.invalidateQueries({ queryKey: ["github-project-repositories"] });
      setCode("");
    },
  });
  if (!status.data) return null;

  const plan = status.data;
  const endDate = plan.expires_at ? new Intl.DateTimeFormat(ru ? "ru-RU" : "en-GB", {
    day: "numeric", month: "long", year: "numeric",
  }).format(new Date(plan.expires_at)) : null;
  const unavailable = gitHubCopy[lang].errors.github_license_status_unavailable;
  const planName = plan.verification_pending ? (ru ? "Проверка Plus" : "Plus verification")
    : plan.licensed ? "QueviFlow Plus" : "QueviFlow Free";

  return (
    <details className="flex shrink-0 items-center text-sm">
      <summary aria-label={ru ? `Тариф ${planName}` : `${planName} plan`} className={`inline-flex h-6 cursor-pointer items-center whitespace-nowrap rounded-full px-2.5 text-xs font-semibold leading-none focus-visible:outline focus-visible:outline-2 ${plan.licensed ? "border border-[var(--qf-ink)] bg-white text-gray-900" : "bg-gray-100 text-gray-800"}`}>
        {plan.verification_pending ? "Plus ···" : plan.licensed ? "Plus" : "Free"}
      </summary>
      <div className="absolute left-0 top-full z-[65] mt-2 w-72 max-w-[85vw] space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-gray-900 shadow-lg">
        <p className="font-semibold">{planName}</p>
        {endDate && <p>{ru ? "Оплачен до\u00a0" : "Paid until "}{endDate}</p>}
        {plan.verification_pending && <>
          <p role="status">{unavailable}</p>
          <Button size="sm" type="button" loading={status.isFetching} onClick={() => void status.refetch()}>
            {ru ? "Повторить проверку" : "Retry verification"}
          </Button>
        </>}
        {!plan.enabled && <p role="status">{gitHubCopy[lang].disabled}</p>}
        {plan.enabled && !plan.licensed && !plan.verification_pending && <a className="font-medium underline" href="https://queviflow.ru/#pricing" target="_blank" rel="noreferrer">{ru ? "Посмотреть тарифы" : "See pricing"}</a>}
        {plan.enabled && <a className="block text-xs underline" href="https://queviflow.ru/#international-payment" target="_blank" rel="noreferrer">
          {ru ? "Оплата из-за рубежа" : "International payments"}
        </a>}
        <label className="block text-xs font-medium">{ru ? "Код команды" : "Team ID"}
          <input className="mt-1 w-full rounded-md border border-gray-300 p-2" value={plan.team_id} readOnly onFocus={(event) => event.currentTarget.select()} />
        </label>
        <details>
          <summary className="cursor-pointer font-medium">{ru ? "Активировать лицензию" : "Activate a license"}</summary>
          <form className="mt-3 space-y-3" onSubmit={(event) => { event.preventDefault(); activation.mutate(); }}>
            <label className="block text-xs font-medium">{ru ? "Почта, указанная при\u00a0оплате" : "Email used at checkout"}
              <input className="mt-1 w-full rounded-md border border-gray-300 p-2" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
            </label>
            <label className="block text-xs font-medium">{ru ? "Код лицензии" : "License code"}
              <input className="mt-1 w-full rounded-md border border-gray-300 p-2" type="text" maxLength={4000} autoComplete="off" required value={code} onChange={(event) => setCode(event.target.value)} />
            </label>
            {activation.isError && <p role="alert" className="text-xs text-red-700">
              {activation.error.message === "github_license_status_unavailable" ? unavailable :
                ru ? "Не удалось активировать. Проверьте почту и код лицензии." : "Activation failed. Check the email and license code."}
            </p>}
            <Button type="submit" size="sm" loading={activation.isPending}>{ru ? "Активировать Plus" : "Activate Plus"}</Button>
          </form>
        </details>
      </div>
    </details>
  );
}

export function WorkspaceHeader({ action }: { action?: ReactNode }) {
  const { member, logout } = useAuth();
  const t = useT();
  const navigate = useNavigate();

  return (
    <header className="qf-header">
      <div className="qf-brand-plan relative flex items-center gap-2">
        <Link to="/board" className="flex items-center rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
          <WorkspaceBrand />
        </Link>
        {member?.kind === "human" && <WorkspacePlan key={member.id} memberId={member.id} />}
      </div>
      <nav className="qf-navigation" aria-label={t("nav.workspaceNavigation")}>
        {pages.map(([href, label]) => <NavLink key={href} to={href} end>{t(label)}</NavLink>)}
      </nav>
      <div className="flex items-center gap-2">
        {action}
        {import.meta.env.MODE === "desktop" && <DesktopUpdates />}
        <LangSwitcher />
        {member && <span className="hidden max-w-[9rem] truncate text-xs text-gray-500 xl:inline" title={member.display_name}>{member.display_name}</span>}
        <Button type="button" size="sm" variant="ghost" onClick={() => { logout(); navigate("/auth"); }}>
          {t("nav.signOut")}
        </Button>
      </div>
    </header>
  );
}
