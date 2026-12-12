import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { aiCopy, aiError, type AiCopy } from "../lib/aiCopy";
import { aiProviders } from "../lib/aiProviders";
import { managedAi, taskGitHub, type AiAttempt, type AiState, type Task } from "../lib/api";
import { useAuth } from "../lib/auth";
import { gitHubCopy, gitHubError } from "../lib/gitHubCopy";
import { useLang } from "../lib/i18n";
import { qk } from "../lib/queryKeys";
import { AgentProfileDialog } from "./AgentProfileDialog";
import { AiLaunchTemplatesDialog } from "./AiLaunchTemplatesDialog";
import { TaskProjectRules } from "./TaskProjectRules";
import { Button } from "./ui/Button";
import { Textarea } from "./ui/Input";
import { Select } from "./ui/Select";

const running = new Set<AiState>(["queued_work", "running_work", "queued_review", "running_review"]);
type Decision = "start" | "approve" | "changes" | "retry" | "cancel";

function Result({ attempt, copy }: { attempt: AiAttempt; copy: AiCopy }) {
  return <div className="space-y-3 break-words text-sm">
    {!!attempt.attachments?.length && <details className="rounded-lg border border-gray-200 bg-white p-2.5">
      <summary className="cursor-pointer font-medium">{copy.runAttachments.title} ({attempt.attachments.length})</summary>
      <ul className="mt-2 space-y-1 text-xs text-gray-700">
        {attempt.attachments.map(({ id, name, state }) => <li key={id}>{name} · {copy.runAttachments[state]}</li>)}
      </ul>
    </details>}
    {!!attempt.project_documents?.length && <details className="rounded-lg border border-gray-200 bg-white p-2.5">
      <summary className="cursor-pointer font-medium">{copy.runAttachments.projectTitle} ({attempt.project_documents.length})</summary>
      <ul className="mt-2 space-y-1 text-xs text-gray-700">
        {attempt.project_documents.map(({ id, name, state }) => <li key={id}>{name} · {copy.runAttachments[state]}</li>)}
      </ul>
    </details>}
    {!!attempt.project_rules?.length && <details className="rounded-lg border border-gray-200 bg-white p-2.5">
      <summary className="cursor-pointer font-medium">{copy.projectRules.applied} ({attempt.project_rules.length})</summary>
      <ul className="mt-2 space-y-1 pl-4 text-xs text-gray-700">
        {attempt.project_rules.map((rule) => <li key={rule.id} className="list-disc whitespace-pre-wrap break-words">
          {rule.text} {rule.source_url && <a href={rule.source_url} target="_blank" rel="noreferrer"
            className="text-brand-700 underline">{copy.projectRules.openSource}</a>}
        </li>)}
      </ul>
    </details>}
    {attempt.draft && <section className="rounded-lg border border-gray-200 bg-white p-3">
      <h4 className="font-medium text-gray-900">{copy.result}</h4>
      <p className="mt-1 whitespace-pre-wrap text-gray-700">{attempt.draft}</p>
    </section>}
    {attempt.github && <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-3">
      <h4 className="font-medium text-gray-900">{copy.code.changes}</h4>
      <p className="break-all text-xs text-gray-600">{attempt.github.repository} · <code>{attempt.github.branch}</code></p>
      {attempt.github.files.length === 0 && <p className="text-gray-700">{copy.code.empty}</p>}
      {attempt.github.files.map((file) => <details key={file.path} className="rounded-lg border border-gray-200 p-2">
        <summary className="cursor-pointer break-all font-mono text-xs font-medium">
          {file.path} {file.new && <span className="font-sans text-gray-600">· {copy.code.newFile}</span>}
        </summary>
        <pre className="mt-2 max-h-80 overflow-auto rounded bg-gray-50 p-2 text-xs" tabIndex={0}
          aria-label={file.path}>{file.diff || copy.code.emptyFile}</pre>
      </details>)}
    </section>}
    {attempt.review && <section className="rounded-lg border border-gray-200 bg-white p-3">
      <h4 className="font-medium text-gray-900">{copy.review}</h4>
      <p className="mt-1 font-medium text-brand-700">{copy.verdicts[attempt.review.verdict]}</p>
      <p className="mt-1 whitespace-pre-wrap text-gray-700">{attempt.review.findings}</p>
      {attempt.review.evidence.length > 0 && <>
        <p className="mt-2 text-xs font-medium text-gray-700">{copy.evidence}</p>
        <ul className="ml-4 list-disc text-xs text-gray-600">
          {attempt.review.evidence.map((evidence, index) => <li key={index}>{evidence}</li>)}
        </ul>
      </>}
    </section>}
    {attempt.feedback && <p className="whitespace-pre-wrap text-gray-700">{copy.feedback} — {attempt.feedback}</p>}
    {attempt.error && <p role="alert" className="text-red-700">{aiError(copy, attempt.error)}</p>}
  </div>;
}

export function TaskAiWorkflow({ task, onOpenTask, onOpenContext }: {
  task: Task;
  onOpenTask?: (id: string) => void;
  onOpenContext?: () => void;
}) {
  const { lang } = useLang();
  const copy = aiCopy[lang];
  const client = useQueryClient();
  const queryKey = qk.aiWorkflow(task.id);
  const [worker, setWorker] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [reviewEnabled, setReviewEnabled] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [feedback, setFeedback] = useState("");
  const [selectedRules, setSelectedRules] = useState<string[]>([]);
  const [ruleDraft, setRuleDraft] = useState<string | null>(null);
  const [branchId, setBranchId] = useState("");
  const [fileInput, setFileInput] = useState("");
  const paths = [...new Set(fileInput.split(/\r?\n/).map((path) => path.trim()).filter(Boolean))];
  const query = useQuery({
    queryKey, queryFn: () => managedAi.workflow(task.id),
    refetchInterval: (entry) => {
      const state = entry.state.data?.attempts[0]?.state;
      return state && running.has(state) ? 1400 : false;
    },
  });
  const latest = query.data?.attempts[0];
  useEffect(() => {
    if (latest?.state === "approval" || latest?.state === "failed") {
      client.invalidateQueries({ queryKey: qk.tasks(task.product_id) });
      client.invalidateQueries({ queryKey: qk.taskDetail(task.id) });
      client.invalidateQueries({ queryKey: qk.taskEvents(task.id) });
      client.invalidateQueries({ queryKey: ["events"] });
    }
  }, [client, latest?.id, latest?.state, task.id, task.product_id]);
  const canStart = Boolean(query.data) && (!latest || latest.state === "approved" || latest.state === "cancelled");
  const { member } = useAuth();
  const { data: plan } = useQuery({
    queryKey: qk.githubConnection(member?.id), queryFn: taskGitHub.connection, enabled: member?.kind === "human",
  });
  const { data: setup } = useQuery({ queryKey: qk.aiSetup(), queryFn: managedAi.setup, enabled: canStart });
  const { data: branches = [] } = useQuery({
    queryKey: qk.githubBranches(task.id), queryFn: () => taskGitHub.branches(task.id), enabled: canStart && plan?.licensed === true,
  });
  const selectedBranch = plan?.licensed ? branches.find((branch) => branch.id === branchId) : undefined;
  const validFiles = !branchId || (!!selectedBranch && paths.length >= 1 && paths.length <= 4);
  const needPublish = Boolean(latest?.github?.files.length);
  const templatesQuery = useQuery({
    queryKey: qk.aiTemplates(), queryFn: managedAi.templates, enabled: canStart && !!setup?.connected,
  });
  const templates = templatesQuery.data ?? [];
  const activeProviders = new Set(setup?.connections.filter(({ available }) => available).map(({ provider }) => provider));
  const profiles = setup?.profiles.filter(({ provider }) => activeProviders.has(provider)) ?? [];
  const profileIds = new Set(profiles.map(({ id }) => id));
  const reviewId = reviewEnabled ? reviewer || null : null;
  const activeTemplate = templates.find((item) => item.id === selectedTemplateId
    && item.worker_id === worker && item.reviewer_id === reviewId);
  const validSelection = profileIds.has(worker)
    && (!reviewEnabled || (!!reviewId && profileIds.has(reviewId) && worker !== reviewId));
  const mutation = useMutation({
    mutationFn: (decision: Decision) => decision === "start"
      ? managedAi.start(task.id, worker, reviewEnabled ? reviewer : undefined, selectedRules,
        selectedBranch && { branch_id: selectedBranch.id, paths })
      : managedAi.decide(task.id, latest!.id, decision, decision === "changes" ? feedback.trim() : ""),
    onSuccess: (next) => {
      setFeedback("");
      client.setQueryData(queryKey, next);
      client.invalidateQueries({ queryKey: qk.tasks(task.product_id) });
      client.invalidateQueries({ queryKey: qk.taskDetail(task.id) });
      client.invalidateQueries({ queryKey: qk.taskEvents(task.id) });
      client.invalidateQueries({ queryKey: qk.githubBranches(task.id) });
    },
    onError: (error) => {
      if (error instanceof Error && error.message === "project_rule_unavailable") {
        setSelectedRules([]);
        void client.invalidateQueries({ queryKey: qk.projectRules(task.product_id) });
      }
      return client.invalidateQueries({ queryKey });
    },
  });

  if (query.isLoading) return null;
  const error = mutation.error ?? query.error;
  const errorCopy = error instanceof Error && Object.hasOwn(gitHubCopy[lang].errors, error.message)
    ? gitHubError(gitHubCopy[lang], error) : aiError(copy, error);
  return <section className="qf-workflow space-y-3 border p-4" aria-label={copy.workflow}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-sm font-semibold text-gray-900">{copy.workflow}</h3>
      {latest && <span role="status" className="qf-workflow-state text-xs font-medium">{copy.states[latest.state]}</span>}
    </div>
    {latest && <>
      <ol className="qf-workflow-stages gap-2 text-xs">
        {[[copy.worker, latest.worker], [copy.reviewer, latest.reviewer],
          [copy.human, latest.state === "approved" || latest.state === "approval" ? copy.states[latest.state] : "—"]]
          .filter(([, value]) => value !== null)
          .map(([label, value]) => <li key={label} className="bg-white p-2">
            <span className="text-gray-600">{label}</span><p className="break-words font-medium">{value}</p>
          </li>)}
      </ol>
      <Result attempt={latest} copy={copy} />
      {latest.state === "approval" && (query.data?.can_decide ? <div className="space-y-2">
        <Textarea id="ai-review-feedback" label={copy.feedback} maxLength={4000} rows={2}
          value={feedback} onChange={(event) => setFeedback(event.target.value)} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={mutation.isPending} loading={mutation.isPending && mutation.variables === "approve"}
            onClick={() => mutation.mutate("approve")}>{needPublish ? copy.code.publish : copy.approve}</Button>
          <Button type="button" size="sm" variant="secondary" disabled={mutation.isPending || !feedback.trim()}
            onClick={() => mutation.mutate("changes")}>{copy.changes}</Button>
          {feedback.trim() && <Button type="button" size="sm" variant="ghost"
            onClick={() => setRuleDraft(feedback.trim().slice(0, 1200))}>{copy.projectRules.add}</Button>}
          {needPublish && <Button type="button" size="sm" variant="ghost" disabled={mutation.isPending}
            onClick={() => mutation.mutate("cancel")}>{copy.stop}</Button>}
        </div>
      </div> : <p className="text-sm text-gray-600">{copy.waiting}</p>)}
      {query.data?.can_decide && (running.has(latest.state) || latest.state === "failed") && <div className="flex flex-wrap gap-2">
        {latest.state === "failed" && <Button type="button" size="sm" disabled={mutation.isPending}
          onClick={() => mutation.mutate("retry")}>{copy.retry}</Button>}
        <Button type="button" size="sm" variant="secondary" disabled={mutation.isPending}
          onClick={() => mutation.mutate("cancel")}>{copy.stop}</Button>
      </div>}
    </>}
    <TaskProjectRules task={task} copy={copy} selectable={canStart} selected={selectedRules}
      onSelect={setSelectedRules} draft={ruleDraft} onDraftChange={setRuleDraft}
      onOpenTask={onOpenTask} onOpenContext={onOpenContext} />
    {canStart && (setup?.connected ? <>
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        if (validSelection && validFiles && !mutation.isPending) mutation.mutate("start");
      }}>
        <div className="qf-workflow-controls">
          {templates.length > 0 && <Select id="ai-template" label={copy.template} value={activeTemplate?.id ?? ""}
            onChange={(event) => {
              const template = templates.find(({ id }) => id === event.target.value);
              setSelectedTemplateId(template?.id ?? "");
              if (!template) return;
              setWorker(template.worker_id);
              setReviewer(template.reviewer_id ?? "");
              setReviewEnabled(template.reviewer_id !== null);
            }}>
            <option value="">{copy.selectTemplate}</option>
            {templates.map((template) => <option key={template.id} value={template.id}
              disabled={!profileIds.has(template.worker_id) || (!!template.reviewer_id && !profileIds.has(template.reviewer_id))}>
              {template.name}
            </option>)}
          </Select>}
          <Select id="ai-worker" label={copy.worker} value={worker} required onChange={(event) => setWorker(event.target.value)}>
            <option value="">{copy.select}</option>
            {profiles.map((profile) => <option key={profile.id} value={profile.id} disabled={profile.id === reviewer}>
              {profile.name} ({aiProviders[profile.provider].label})
            </option>)}
          </Select>
          <div className="flex flex-wrap gap-2">
            {profiles.length > 0 && <Button type="button" size="sm" variant="secondary"
              onClick={() => setTemplatesOpen(true)}>{copy.templates}</Button>}
            <Button type="button" size="sm" variant="secondary" onClick={() => setProfileOpen(true)}>
              {copy.create}
            </Button>
            {(profiles.length >= 2 || reviewEnabled) && <Button type="button" size="sm" variant="secondary"
              aria-expanded={reviewEnabled} aria-controls={reviewEnabled ? "ai-reviewer" : undefined}
              onClick={() => {
                if (reviewEnabled) setReviewer("");
                setReviewEnabled(!reviewEnabled);
              }}>
              {reviewEnabled ? copy.omitReview : copy.addReview}
            </Button>}
          </div>
          {reviewEnabled && <Select id="ai-reviewer" label={copy.reviewer} value={reviewer}
            required onChange={(event) => setReviewer(event.target.value)}>
            <option value="">{copy.select}</option>
            {profiles.map((profile) => <option key={profile.id} value={profile.id} disabled={profile.id === worker}>
              {profile.name} ({aiProviders[profile.provider].label})
            </option>)}
          </Select>}
        </div>
        {branches.length > 0 && <div className="space-y-2 rounded-lg border border-gray-200 bg-white p-3">
          <Select id="ai-code-branch" label={copy.code.branch} value={branchId}
            onChange={(event) => { setBranchId(event.target.value); setFileInput(""); }}>
            <option value="">{copy.code.textOnly}</option>
            {branches.map(({ id, repository, branch }) => <option key={id} value={id}>{repository} · {branch}</option>)}
          </Select>
          {branchId && <>
            <Textarea id="ai-code-paths" label={copy.code.paths} value={fileInput} maxLength={970} rows={3}
              onChange={(event) => setFileInput(event.target.value)} />
            <p className="text-xs text-gray-600">{copy.code.hint}</p>
          </>}
        </div>}
        <p className="text-xs text-gray-600">{copy.runAttachments.hint}</p>
        <p className="text-xs text-gray-600">{copy.runAttachments.projectHint}</p>
        <p className="text-xs text-gray-600">{copy.soloHint}</p>
        <Button type="submit" size="sm" loading={mutation.isPending} disabled={!validSelection || !validFiles}>
          {latest ? copy.startAgain : copy.start}
        </Button>
      </form>
      {profileOpen && <AgentProfileDialog connections={setup.connections}
        onClose={() => setProfileOpen(false)} onSaved={(profile) => setWorker(profile.id)} />}
      {templatesOpen && <AiLaunchTemplatesDialog templates={templatesQuery} profiles={profiles}
        current={{ worker_id: worker, reviewer_id: reviewId }} copy={copy} onClose={() => setTemplatesOpen(false)} />}
    </> : setup && <div className="space-y-1 text-sm">
      <p className="text-gray-600">{copy.setupFirst}</p>
      <Link to="/agents" className="font-medium text-brand-700 underline">{copy.agentsLink}</Link>
    </div>)}
    {error && <p role="alert" className="text-sm text-red-700">{errorCopy}</p>}
    {(query.data?.attempts.length ?? 0) > 1 && <details className="rounded-lg border border-gray-200 bg-white p-3">
      <summary className="cursor-pointer text-sm font-medium text-gray-800">{copy.history}</summary>
      {query.data!.attempts.slice(1).map((attempt) => <div key={attempt.id} className="mt-3 border-t border-gray-200 pt-3">
        <p className="mb-2 text-xs text-gray-600">{copy.attempt} {attempt.number} · {copy.states[attempt.state]}</p>
        <Result attempt={attempt} copy={copy} />
      </div>)}
    </details>}
  </section>;
}
