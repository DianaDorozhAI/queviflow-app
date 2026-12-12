import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { aiCopy, aiError } from "../lib/aiCopy";
import { managedAi, type AiConnection, type AiProfile, type AiProvider, type AiSetup } from "../lib/api";
import { aiProviders } from "../lib/aiProviders";
import { useLang } from "../lib/i18n";
import { qk } from "../lib/queryKeys";
import { Button } from "./ui/Button";
import { Input, Textarea } from "./ui/Input";
import { Modal } from "./ui/Modal";
import { Select } from "./ui/Select";

interface Props {
  profile?: AiProfile;
  connections: AiConnection[];
  onClose: () => void;
  onSaved?: (profile: AiProfile) => void;
}

export function AgentProfileDialog({ profile, connections, onClose, onSaved }: Props) {
  const { lang } = useLang();
  const copy = aiCopy[lang];
  const formId = useId();
  const client = useQueryClient();
  const [name, setName] = useState(profile?.name ?? "");
  const activeConnections = connections.filter((item) => item.available);
  const [provider, setProvider] = useState<AiProvider | "">(profile?.provider ?? activeConnections[0]?.provider ?? "");
  const [model, setModel] = useState(profile?.model ?? "");
  const [instructions, setInstructions] = useState(profile?.instructions ?? "");
  const connection = connections.find((item) => item.provider === provider);
  const providerCanSave = !!provider && (connection?.available || provider === profile?.provider);
  const mutation = useMutation({
    mutationFn: (selected: AiProvider) => managedAi.saveProfile({
      name: name.trim(), provider: selected, model: model.trim() || null, instructions: instructions.trim(),
    }, profile?.id),
    onSuccess: (saved) => {
      client.setQueryData<AiSetup>(qk.aiSetup(), (current) => current && ({
        ...current,
        profiles: profile
          ? current.profiles.map((item) => item.id === saved.id ? saved : item)
          : [...current.profiles, saved],
      }));
      client.invalidateQueries({ queryKey: qk.aiSetup() });
      client.invalidateQueries({ queryKey: qk.members() });
      onSaved?.(saved);
      onClose();
    },
  });
  const cancel = () => {
    if (!mutation.isPending) onClose();
  };

  return (
    <Modal open onClose={cancel} title={profile ? copy.editProfile : copy.newProfile} description={copy.profileHint}
      footer={<>
        <Button type="button" variant="secondary" disabled={mutation.isPending} onClick={cancel}>{copy.cancel}</Button>
        <Button type="submit" form={formId} loading={mutation.isPending}
          disabled={!name.trim() || !instructions.trim() || !providerCanSave}>
          {copy.save}
        </Button>
      </>}>
      <form id={formId} className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (provider && providerCanSave && !mutation.isPending) mutation.mutate(provider);
        }}>
        <Input label={copy.name} required maxLength={200} value={name} placeholder={copy.nameExample}
          data-modal-autofocus onChange={(event) => setName(event.target.value)} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Select id={`${formId}-provider`} label={copy.provider} value={provider} required onChange={(event) => {
            setProvider(event.target.value as AiProvider | "");
            setModel("");
          }}>
            {!provider && <option value="">{copy.pickProvider}</option>}
            {profile && !activeConnections.some((item) => item.provider === profile.provider) && (
              <option value={profile.provider}>
                {aiProviders[profile.provider].label} ({copy.connectionUnavailable})
              </option>
            )}
            {activeConnections.map((item) => (
              <option key={item.provider} value={item.provider}>{aiProviders[item.provider].label}</option>
            ))}
          </Select>
          <Input label={copy.modelOverride} maxLength={120}
            placeholder={connection?.model && connection.model !== "default" ? connection.model : copy.defaultModel}
            value={model} onChange={(event) => setModel(event.target.value)} />
        </div>
        <Textarea label={copy.instructions} required rows={5} maxLength={8000} value={instructions}
          onChange={(event) => setInstructions(event.target.value)} />
        {mutation.isError && <p role="alert" className="text-sm text-red-700">{aiError(copy, mutation.error)}</p>}
      </form>
    </Modal>
  );
}
