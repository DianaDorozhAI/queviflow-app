import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { managedAi, type AiConnection, type AiProvider } from "../lib/api";
import { aiCopy, aiError, type AiCopy } from "../lib/aiCopy";
import { aiProviders } from "../lib/aiProviders";
import { qk } from "../lib/queryKeys";
import { useLang } from "../lib/i18n";
import { AgentProfileDialog } from "./AgentProfileDialog";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Modal } from "./ui/Modal";
import { Select } from "./ui/Select";
import { LoadingState, ErrorState } from "./ui/StateViews";

function ConnectionDialog({ connection, providers, copy, onClose }: {
  connection?: AiConnection;
  providers: AiProvider[];
  copy: AiCopy;
  onClose: () => void;
}) {
  const formId = useId();
  const client = useQueryClient();
  const [provider, setProvider] = useState<AiProvider>(connection?.provider ?? providers[0]);
  const [model, setModel] = useState(connection?.model ?? aiProviders[provider].defaultModel);
  const [key, setKey] = useState("");
  const requiresKey = provider !== "ollama";
  const keyLabel = provider === "anthropic" ? copy.anthropicKey : provider === "codex" ? copy.pairing : copy.apiKey;
  const hint = provider === "anthropic" ? copy.anthropicHint : provider === "ollama" ? copy.ollamaHint
    : provider === "openai" ? copy.modelKeyHint : "";

  const mutation = useMutation({
    mutationFn: () => managedAi.connect({
      provider, model: model.trim(), api_key: requiresKey ? key.trim() || undefined : undefined,
    }),
    onSuccess: (saved) => {
      client.setQueryData(qk.aiSetup(), saved);
      onClose();
    },
  });
  const close = () => { if (!mutation.isPending) onClose(); };
  const submitEnabled = Boolean(model.trim()) && (!requiresKey || !!connection || Boolean(key.trim()));

  return (
    <Modal open onClose={close} title={connection ? copy.editConnection : copy.addConnection}
      footer={<>
        <Button type="button" variant="secondary" disabled={mutation.isPending} onClick={close}>{copy.cancel}</Button>
        <Button type="submit" form={formId} loading={mutation.isPending} disabled={!submitEnabled}>{copy.connect}</Button>
      </>}>
      <form id={formId} className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (submitEnabled && !mutation.isPending) mutation.mutate();
      }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select id="model-provider" label={copy.provider} value={provider}
            disabled={!!connection || mutation.isPending} onChange={(event) => {
              const next = event.target.value as AiProvider;
              setProvider(next);
              setModel(aiProviders[next].defaultModel);
              setKey("");
              mutation.reset();
            }}>
            {providers.map((choice) => <option key={choice} value={choice}>{aiProviders[choice].label}</option>)}
          </Select>
          <Input id="connection-model" label={copy.model} required maxLength={120} value={model}
            disabled={mutation.isPending} placeholder={provider === "ollama" ? copy.modelExample : undefined}
            onChange={(event) => setModel(event.target.value)} />
        </div>
        {requiresKey && <Input id="connection-secret" label={keyLabel} value={key} type="password"
          autoComplete="off" maxLength={512} required={!connection} disabled={mutation.isPending}
          placeholder={connection ? "••••••••" : undefined} onChange={(event) => setKey(event.target.value)} />}
        {hint && (!connection || !requiresKey) && <p className="text-sm text-gray-600">{hint}</p>}
        {mutation.isError && <p role="alert" className="text-sm text-red-700">{aiError(copy, mutation.error)}</p>}
      </form>
    </Modal>
  );
}

export function ManagedAgents() {
  const { lang } = useLang();
  const copy = aiCopy[lang];
  const query = useQuery({ queryKey: qk.aiSetup(), queryFn: managedAi.setup });
  const [editing, setEditing] = useState<string | null>(null);
  const [connectionEditor, setConnectionEditor] = useState<AiProvider | "new" | null>(null);
  if (query.isLoading) return <LoadingState />;
  if (query.isError || !query.data) return <ErrorState message={copy.genericError} onRetry={() => query.refetch()} />;

  const setup = query.data;
  const connections = new Map(setup.connections.map((item) => [item.provider, item]));
  const unusedProviders = setup.providers.filter((provider) => !connections.has(provider));
  const selectedConnection = connectionEditor && connectionEditor !== "new" ? connections.get(connectionEditor) : undefined;
  const choices = selectedConnection ? [selectedConnection.provider] : unusedProviders;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <section className="qf-panel qf-model-panel space-y-4" aria-labelledby="model-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="model-heading" className="font-semibold text-gray-900">{copy.ai}</h2>
          {unusedProviders.length > 0 && <Button type="button" size="sm" disabled={!setup.available}
            onClick={() => setConnectionEditor("new")}>{copy.addConnection}</Button>}
        </div>
        {!setup.available ? <p className="text-sm text-gray-600">{copy.unavailable}</p>
          : setup.connections.length === 0 && <p className="text-sm text-gray-600">{copy.noConnections}</p>}
        {setup.connections.length > 0 && <ul className="grid gap-2">
          {setup.connections.map((item) => (
            <li key={item.provider} className="qf-profile-row flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 break-words">
                <p className="text-sm font-medium text-gray-900">{aiProviders[item.provider].label}</p>
                <p className="text-xs text-gray-600">{item.model === "default" ? copy.defaultModel : item.model}</p>
                {!item.available && <p className="mt-1 text-xs text-gray-600">{copy.connectionUnavailable}</p>}
              </div>
              <Button type="button" size="sm" variant="secondary" disabled={!setup.available || !setup.providers.includes(item.provider)}
                aria-label={`${copy.editConnection} ${aiProviders[item.provider].label}`}
                onClick={() => setConnectionEditor(item.provider)}>{copy.edit}</Button>
            </li>
          ))}
        </ul>}
      </section>
      <section className="qf-panel space-y-3" aria-labelledby="profiles-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="profiles-heading" className="font-semibold text-gray-900">{copy.profiles}</h2>
          <Button type="button" variant="secondary" size="sm" disabled={!setup.connected} onClick={() => setEditing("new")}>{copy.create}</Button>
        </div>
        {setup.profiles.length === 0 && (
          <p className="text-sm text-gray-600">{setup.connected ? copy.empty : copy.connectBeforeProfile}</p>
        )}
        {setup.profiles.map((profile) => {
          const connection = connections.get(profile.provider);
          const model = profile.model ?? connection?.model;
          return (
            <div className="qf-profile-row flex items-center justify-between gap-3" key={profile.id}>
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white text-xs font-semibold text-gray-700" aria-hidden="true">{profile.name.slice(0, 1)}</span>
                <div className="min-w-0 break-words">
                  <p className="text-sm font-medium text-gray-900">{profile.name}</p>
                  <p className="text-xs text-gray-600">
                    {aiProviders[profile.provider].label}
                    {model && ` · ${model === "default" ? copy.defaultModel : model}`}
                  </p>
                  {!connection?.available && <p className="mt-1 text-xs text-gray-600">{copy.connectionUnavailable}</p>}
                </div>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(profile.id)}>{copy.edit}</Button>
            </div>
          );
        })}
      </section>
      {connectionEditor && choices.length > 0 && (
        <ConnectionDialog key={connectionEditor} connection={selectedConnection} providers={choices}
          copy={copy} onClose={() => setConnectionEditor(null)} />
      )}
      {editing && <AgentProfileDialog key={editing} connections={setup.connections}
        profile={setup.profiles.find((profile) => profile.id === editing)} onClose={() => setEditing(null)} />}
    </div>
  );
}
