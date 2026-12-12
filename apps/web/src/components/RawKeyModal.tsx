import { useState } from "react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { useT } from "../lib/i18n";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Held only in parent component state and discarded on close. */
  rawKey: string;
  prefix: string;
  desktop: boolean;
}

export function RawKeyModal({ open, onClose, rawKey, prefix, desktop }: Props) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const t = useT();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawKey);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("rawKey.title")}
      description={t("rawKey.warning")}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>{t("rawKey.done")}</Button>
          <Button type="button" onClick={handleCopy} data-modal-autofocus>
            <svg className="size-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              {copyState === "copied" ? (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="m5 12 4 4L19 6" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2m-6 12h8a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2Z" />
              )}
            </svg>
            {t(copyState === "copied" ? "rawKey.copied" : "rawKey.copy")}
          </Button>
        </>
      }
    >
      <div className="qf-issued-key">
        <div className="qf-issued-key-field">
          <div className="qf-issued-key-heading">
            <span className="font-semibold">{t("rawKey.label")}</span>
            <span>{t("rawKey.prefix")}&nbsp;<code>{prefix}</code></span>
          </div>
          <code className="qf-issued-key-secret">{rawKey}</code>
        </div>

        <p role="status" className={copyState === "error" ? "text-sm" : "sr-only"}>
          {copyState === "error" && t("rawKey.copyError")}
          {copyState === "copied" && t("rawKey.copied")}
        </p>

        <div className="qf-issued-key-next">
          <p className="font-semibold">{t("rawKey.next")}</p>
          <p>{t(desktop ? "rawKey.nextDesktop" : "rawKey.nextServer")}</p>
        </div>
      </div>
    </Modal>
  );
}
