// Agents admin page — /agents (human JWT, admin-only conceptually).
// Lists agent members + key counts; create agent; issue/rotate/deactivate keys.
// Raw key is held only in component state (rawKeyModal) and never stored/logged.

import { useState, type FormEvent } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  agentsApi,
  ApiError,
  type AgentMember,
  type ApiKeyInfo,
  type IssuedKey,
} from "../lib/api";
import { qk } from "../lib/queryKeys";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { RawKeyModal } from "../components/RawKeyModal";
import { ManagedAgents } from "../components/ManagedAgents";
import { WorkspaceHeader } from "../components/WorkspaceHeader";
import { aiCopy } from "../lib/aiCopy";
import { useLang } from "../lib/i18n";
import {
  LoadingState,
  ErrorState,
  EmptyState,
} from "../components/ui/StateViews";
import { useNavigate } from "react-router-dom";

// ---------------------------------------------------------------------------
// Key list sub-panel
// ---------------------------------------------------------------------------

interface KeysPanelProps {
  agentId: string;
  onIssuedKey: (issued: IssuedKey) => void;
}

function KeysPanel({ agentId, onIssuedKey }: KeysPanelProps) {
  const queryClient = useQueryClient();
  const t = useT();

  const keysQuery = useQuery({
    queryKey: qk.agentKeys(agentId),
    queryFn: () => agentsApi.listKeys(agentId),
  });

  const issueMutation = useMutation({
    mutationFn: () => agentsApi.issueKey(agentId),
    onSuccess: (issued) => {
      // Invalidate keys list so prefix + status appear immediately
      queryClient.invalidateQueries({ queryKey: qk.agentKeys(agentId) });
      // Also bump agent list so key_count updates
      queryClient.invalidateQueries({ queryKey: qk.agents() });
      // Pass raw key up — shown once in parent modal, never stored here
      onIssuedKey(issued);
    },
  });

  const rotateMutation = useMutation({
    mutationFn: (keyId: string) => agentsApi.rotateKey(agentId, keyId),
    onSuccess: (issued) => {
      queryClient.invalidateQueries({ queryKey: qk.agentKeys(agentId) });
      onIssuedKey(issued);
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (keyId: string) => agentsApi.deactivateKey(agentId, keyId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.agentKeys(agentId) });
      queryClient.invalidateQueries({ queryKey: qk.agents() });
    },
  });

  const mutationError =
    issueMutation.error ?? rotateMutation.error ?? deactivateMutation.error;
  const mutationErrorMsg =
    mutationError instanceof ApiError ? mutationError.message : null;

  if (keysQuery.isLoading) return <LoadingState message={t("keys.loading")} />;
  if (keysQuery.isError) {
    return (
      <ErrorState
        message={t("keys.failedLoad")}
        onRetry={() => keysQuery.refetch()}
      />
    );
  }

  const keys: ApiKeyInfo[] = keysQuery.data ?? [];

  return (
    <div className="flex flex-col gap-3">
      {mutationErrorMsg && (
        <p
          className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600"
          role="alert"
        >
          {mutationErrorMsg}
        </p>
      )}

      {keys.length === 0 ? (
        <EmptyState message={t("keys.noKeys")} />
      ) : (
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
          {keys.map((k) => (
            <li
              key={k.id}
              className="flex items-center justify-between gap-3 px-3 py-2"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <code className="text-xs font-mono text-gray-700">{k.prefix}…</code>
                <div className="flex items-center gap-2">
                  <span
                    className={
                      k.is_active
                        ? "text-xs text-green-600"
                        : "text-xs text-gray-400"
                    }
                  >
                    {k.is_active ? t("keys.active") : t("keys.inactive")}
                  </span>
                  {k.last_used_at && (
                    <>
                      <span className="text-xs text-gray-300">·</span>
                      <span className="text-xs text-gray-400">
                        {t("keys.lastUsed", {
                          date: new Date(k.last_used_at).toLocaleDateString(),
                        })}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={
                    rotateMutation.isPending &&
                    rotateMutation.variables === k.id
                  }
                  disabled={
                    deactivateMutation.isPending || rotateMutation.isPending
                  }
                  onClick={() => rotateMutation.mutate(k.id)}
                >
                  {t("keys.rotate")}
                </Button>
                {k.is_active && (
                  <Button
                    variant="danger"
                    size="sm"
                    loading={
                      deactivateMutation.isPending &&
                      deactivateMutation.variables === k.id
                    }
                    disabled={
                      deactivateMutation.isPending || rotateMutation.isPending
                    }
                    onClick={() => deactivateMutation.mutate(k.id)}
                  >
                    {t("keys.deactivate")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Button
        variant="secondary"
        size="sm"
        loading={issueMutation.isPending}
        onClick={() => issueMutation.mutate()}
        className="self-start"
      >
        {t("keys.issueNew")}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Create agent modal
// ---------------------------------------------------------------------------

interface CreateAgentModalProps {
  open: boolean;
  onClose: () => void;
}

function CreateAgentModal({ open, onClose }: CreateAgentModalProps) {
  const queryClient = useQueryClient();
  const t = useT();
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: () => agentsApi.create({ display_name: displayName }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.agents() });
      handleClose();
    },
    onError: (err) => {
      setError(
        err instanceof ApiError ? err.message : t("agents.failedCreate")
      );
    },
  });

  const handleClose = () => {
    setDisplayName("");
    setError(null);
    onClose();
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!displayName.trim()) {
      setError(t("agents.displayNameRequired"));
      return;
    }
    createMutation.mutate();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!createMutation.isPending) handleClose();
      }}
      title={t("agents.createAgent")}
      description={t("agents.createExternalDescription")}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={handleClose}
            disabled={createMutation.isPending}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form="create-agent-form"
            loading={createMutation.isPending}
            disabled={!displayName.trim()}
          >
            {t("agents.createExternalSubmit")}
          </Button>
        </>
      }
    >
      <form
        id="create-agent-form"
        onSubmit={handleSubmit}
        className="flex flex-col gap-4"
      >
        <Input
          label={t("agents.displayName")}
          required
          placeholder={t("agents.externalNameExample")}
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          data-modal-autofocus
        />
        {error && (
          <p
            className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600"
            role="alert"
          >
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Agent row (expandable)
// ---------------------------------------------------------------------------

interface AgentRowProps {
  agent: AgentMember;
  onIssuedKey: (issued: IssuedKey) => void;
}

function AgentRow({ agent, onIssuedKey }: AgentRowProps) {
  const [expanded, setExpanded] = useState(false);
  const t = useT();

  const keyCountLabel =
    agent.key_count === 1
      ? t("agents.keyCount_one", { count: agent.key_count })
      : t("agents.keyCount_other", { count: agent.key_count });

  return (
    <li className="flex flex-col">
      {/* Summary row */}
      <button
        className="flex w-full items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-4 py-3 text-left hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <div className="flex items-center gap-3">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-purple-100 text-xs font-semibold text-purple-700">
            {agent.display_name.slice(0, 2).toUpperCase()}
          </span>
          <div>
            <p className="text-sm font-medium text-gray-900">
              {agent.display_name}
            </p>
            <p className="text-xs text-gray-400">{keyCountLabel}</p>
          </div>
        </div>
        <svg
          className={`h-4 w-4 text-gray-400 transition-transform ${expanded ? "rotate-180" : ""}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M19 9l-7 7-7-7"
          />
        </svg>
      </button>

      {/* Keys sub-panel */}
      {expanded && (
        <div className="rounded-b-lg border-x border-b border-gray-200 bg-gray-50 px-4 py-3">
          <KeysPanel agentId={agent.id} onIssuedKey={onIssuedKey} />
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// AgentsPage
// ---------------------------------------------------------------------------

export function AgentsPage() {
  const { lang } = useLang();
  const copy = aiCopy[lang];
  const { logout } = useAuth();
  const navigate = useNavigate();
  const t = useT();
  const desktop = window.location.protocol === "queflow:";

  const [createModalOpen, setCreateModalOpen] = useState(false);
  // Holds the raw key for the one-time display modal.
  // NEVER logged, never persisted — discarded when the modal closes.
  const [pendingKey, setPendingKey] = useState<IssuedKey | null>(null);

  const agentsQuery = useQuery({
    queryKey: qk.agents(),
    queryFn: () => agentsApi.list(),
  });

  // ---- Render states ----

  const renderBody = () => {
    if (agentsQuery.isLoading) return <LoadingState message={t("agents.loadingAgents")} />;

    if (agentsQuery.isError) {
      const err = agentsQuery.error;
      if (err instanceof ApiError && err.status === 401) {
        logout();
        navigate("/auth");
        return null;
      }
      return (
        <ErrorState
          message={t("agents.failedAgents")}
          onRetry={() => agentsQuery.refetch()}
        />
      );
    }

    const agents = agentsQuery.data ?? [];

    if (agents.length === 0) {
      return <EmptyState message={t("agents.noAgents")} />;
    }

    return (
      <ul className="flex flex-col gap-3">
        {agents.map((agent) => (
          <AgentRow
            key={agent.id}
            agent={agent}
            onIssuedKey={(issued) => setPendingKey(issued)}
          />
        ))}
      </ul>
    );
  };

  return (
    <div className="qf-shell flex flex-col">
      {/* Topbar */}
      <WorkspaceHeader />

      {/* Main */}
      <main className="qf-main flex-1">
        <div className="mx-auto max-w-5xl">
          <div className="qf-section-banner">
            <h1 className="qf-page-title">{t("agents.title")}</h1>
          </div>
          <ManagedAgents />
          <section className="qf-panel qf-panel-external">
           <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-semibold text-gray-900">{copy.external}</h2>
              <p className="text-sm text-gray-600">
                {t(desktop ? "agents.desktopExternalHint" : "agents.subtitle")}
              </p>
            </div>
            <Button onClick={() => setCreateModalOpen(true)} size="sm">
              {t("agents.createAgent")}
            </Button>
           </div>
           {renderBody()}
          </section>
        </div>
      </main>

      {/* Create agent modal */}
      <CreateAgentModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
      />

      {/* Raw-key once modal — raw key lives only here; cleared on close */}
      {pendingKey && (
        <RawKeyModal
          open={pendingKey !== null}
          onClose={() => setPendingKey(null)}
          rawKey={pendingKey.raw_key}
          prefix={pendingKey.prefix}
          desktop={desktop}
        />
      )}
    </div>
  );
}
