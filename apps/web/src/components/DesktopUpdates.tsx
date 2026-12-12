import { useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useLang } from "../lib/i18n";
import { Button } from "./ui/Button";
import { Modal } from "./ui/Modal";

type Update =
  | { status: "available"; current: string; version: string; notes: string; download: string }
  | { status: "current" | "error" | "unavailable"; current: string };

const day = 24 * 60 * 60 * 1000;
const laterKey = "queviflow_update_later";
const autoKey = "queviflow_auto_check";

async function checkUpdates(): Promise<Update> {
  const response = await fetch("/desktop/updates", { cache: "no-store" });
  if (!response.ok) throw new Error("Update check failed");
  return response.json();
}

function releaseNotes(body: string, ru: boolean) {
  const sections = body.split(/^##\s+(English|Русский|Что нового|What's new)\s*$/gim);
  for (let i = 1; i < sections.length; i += 2) {
    if (/[а-я]/i.test(sections[i]) === ru) return sections[i + 1].trim();
  }
  return body.trim();
}

function updateMessage(update: Update | undefined, ru: boolean) {
  if (!update || update.status === "error") return ru
    ? "Не удалось связаться с GitHub. Проверьте подключение и повторите попытку."
    : "Could not reach GitHub. Check your connection and try again.";
  if (update.status === "unavailable") return ru
    ? "Установщик для вашего компьютера пока недоступен."
    : "The installer for your computer is not available yet.";
  if (update.status === "available") return (ru ? "Доступна новая версия" : "New version available") + " · " + update.version;
  return ru ? "У вас последняя версия QueviFlow." : "QueviFlow is up to date.";
}

export function DesktopUpdates() {
  const ru = useLang().lang === "ru";
  const [open, setOpen] = useState(false);
  const [automatic, setAutomatic] = useState(() => localStorage.getItem(autoKey) !== "off");
  const [later, setLater] = useState(() => localStorage.getItem(laterKey));
  const query = useQuery<Update>({
    queryKey: ["desktop-updates"],
    queryFn: checkUpdates,
    enabled: automatic,
    networkMode: "always",
    staleTime: day,
    refetchInterval: day,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const update: Update | undefined = query.data;
  const available = update && "download" in update ? update : null;
  const [deferredVersion, until] = later?.split(":") ?? [];
  const deferred = deferredVersion === available?.version && Number(until) > Date.now();
  const title = ru ? "Обновления" : "Updates";
  const message = updateMessage(update, ru);
  const postpone = ru ? "Напомнить завтра" : "Remind me tomorrow";

  function remindLater() {
    if (available) {
      const value = available.version + ":" + (Date.now() + day);
      setLater(value);
      localStorage.setItem(laterKey, value);
    }
    setOpen(false);
  }

  function showDetails() {
    setOpen(true);
    if (!update || update.status === "error" || query.isStale) void query.refetch();
  }

  return <>
    <button type="button" onClick={showDetails} aria-haspopup="dialog"
      title={title} aria-label={available ? title + " · " + available.version : title}
      className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-gray-400/20 focus-visible:outline focus-visible:outline-2">
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
      </svg>
      {available && <span aria-hidden="true" className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full border border-[var(--qf-ink)] bg-[var(--qf-lime)]" />}
    </button>
    {createPortal(<>
    {!open && automatic && available && !deferred && (
      <aside className="fixed bottom-5 right-5 z-[75] w-[22rem] max-w-[calc(100vw-2.5rem)] rounded-2xl border border-[var(--qf-line)] bg-white p-5 text-left text-[var(--qf-ink)] shadow-lg">
        <p role="status" className="font-semibold">{message}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={showDetails}>{ru ? "Что нового" : "What’s new"}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={remindLater}>{postpone}</Button>
        </div>
      </aside>
    )}
    <Modal open={open} onClose={remindLater} title={title}
      description={update && (ru ? "Установлена версия " : "Installed version ") + update.current}
      footer={<>
        {available && <Button variant="ghost" onClick={remindLater}>{postpone}</Button>}
        <Button variant={available ? "secondary" : "primary"} loading={query.isFetching}
          onClick={() => void query.refetch()}>{ru ? "Проверить обновления" : "Check for updates"}</Button>
        {available && <a className="qf-button inline-flex items-center rounded-full bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
          href={available.download} target="_blank" rel="noreferrer" onClick={() => window.setTimeout(remindLater, 0)}>
          {ru ? "Скачать " : "Download "}{available.version}
        </a>}
      </>}>
      <div className="space-y-4 text-left text-sm text-[var(--qf-ink)]">
        <p role="status" className="text-base font-semibold">
          {query.isFetching ? (ru ? "Проверяем обновления…" : "Checking for updates…") : message}
        </p>
        {available && <>
          <p className="whitespace-pre-line break-words leading-relaxed">{releaseNotes(available.notes, ru)}</p>
          <p>{ru ? "Откройте скачанный установщик и следуйте его инструкциям. Ваши задачи сохранятся."
            : "Open the downloaded installer and follow its instructions. Your tasks will be preserved."}</p>
        </>}
        <a href="https://github.com/DianaDorozhAI/queviflow-app/releases" target="_blank" rel="noreferrer" className="inline-block underline underline-offset-4">
          {ru ? "История версий на GitHub" : "Version history on GitHub"} ↗
        </a>
        <label className="flex items-center gap-2 border-t border-[var(--qf-line)] pt-4">
          <input type="checkbox" className="h-4 w-4 accent-[var(--qf-ink)]" checked={automatic} onChange={(event) => {
            setAutomatic(event.target.checked);
            localStorage.setItem(autoKey, event.target.checked ? "on" : "off");
          }} />
          {ru ? "Автоматически проверять обновления на GitHub" : "Automatically check GitHub for updates"}
        </label>
      </div>
    </Modal>
    </>, document.body)}
  </>;
}
