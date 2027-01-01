import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { taskGitHub, type GitHubDevice } from "../lib/api";
import { useAuth } from "../lib/auth";
import { gitHubCopy, gitHubError } from "../lib/gitHubCopy";
import { useLang } from "../lib/i18n";
import { qk } from "../lib/queryKeys";
import { TaskBranchReviews } from "./BranchRuleReview";
import { Button } from "./ui/Button";
import { Select } from "./ui/Select";

export function TaskGitHub({ taskId, productId, onOpenTask }: {
  taskId: string;
  productId: string;
  onOpenTask?: (id: string) => void;
}) {
  const titleId = useId();
  const client = useQueryClient();
  const { lang } = useLang();
  const { member } = useAuth();
  const repositoryKey = ["github-repositories", member?.id];
  const copy = gitHubCopy[lang];
  const [device, setDevice] = useState<GitHubDevice | null>(null);
  const [repository, setRepository] = useState("");
  const connectionKey = qk.githubConnection(member?.id);
  const branchesKey = qk.githubBranches(taskId);
  const connection = useQuery({ queryKey: connectionKey, queryFn: taskGitHub.connection });
  const branches = useQuery({
    queryKey: branchesKey, queryFn: () => taskGitHub.branches(taskId),
    enabled: connection.data?.licensed === true,
    refetchInterval: (query) => query.state.data?.length ? 2500 : false,
  });
  const login = connection.data?.login;
  const repositories = useQuery({
    queryKey: [...repositoryKey, login], queryFn: taskGitHub.repositories, enabled: !!login,
  });

  const authorize = useMutation({ mutationFn: taskGitHub.authorize, onSuccess: setDevice });
  const poll = useMutation({
    mutationFn: taskGitHub.poll,
    onSuccess: ({ login: newLogin }) => {
      if (!newLogin) return;
      setDevice(null);
      setRepository("");
      void client.invalidateQueries({ queryKey: connectionKey });
      void client.invalidateQueries({ queryKey: repositoryKey });
    },
  });
  const disconnect = useMutation({
    mutationFn: taskGitHub.disconnect,
    onSuccess: () => {
      setRepository("");
      void client.invalidateQueries({ queryKey: connectionKey });
      client.removeQueries({ queryKey: repositoryKey });
    },
  });
  const create = useMutation({
    mutationFn: (selected: string) => taskGitHub.createBranch(taskId, selected),
    onSuccess: () => {
      setRepository("");
      void client.invalidateQueries({ queryKey: branchesKey });
      void client.invalidateQueries({ queryKey: qk.githubProjectRepositories(productId) });
    },
  });
  const pull = useMutation({
    mutationFn: (branchId: string) => taskGitHub.createPull(taskId, branchId),
    onSuccess: () => void client.invalidateQueries({ queryKey: branchesKey }),
  });
  const review = useMutation({
    mutationFn: (branchId: string) => taskGitHub.reviewRules(taskId, branchId),
    onSuccess: () => void client.invalidateQueries({ queryKey: branchesKey }),
  });
  const active = connection.data?.licensed ? branches.data ?? [] : [];
  const available = repositories.data?.filter((repo) =>
    active.every((branch) => branch.repository !== repo.full_name)
  ) ?? [];
  const firstError = authorize.error ?? poll.error ?? disconnect.error ?? create.error ?? pull.error
    ?? review.error ?? connection.error ?? branches.error ?? repositories.error;
  const pending = authorize.isPending || poll.isPending || disconnect.isPending ||
    create.isPending || pull.isPending || review.isPending;
  const connectPrompt = connection.data?.licensed && !login && !device && (
    <div className="space-y-2">
      <p className="text-sm text-gray-600">{connection.data.enabled ? copy.prompt : copy.disabled}</p>
      {connection.data.enabled && <Button size="sm" type="button" variant="secondary"
        loading={authorize.isPending} onClick={() => { poll.reset(); authorize.mutate(); }}>
        {copy.connect}
      </Button>}
    </div>
  );

  if (connection.data?.verification_pending) {
    return (
      <section id="task-github" aria-labelledby={titleId} className="space-y-3 rounded-xl border border-gray-200 bg-white p-3.5">
        <h3 id={titleId} className="text-sm font-semibold text-gray-900">GitHub</h3>
        <p role="status" className="text-sm text-gray-600">{copy.errors.github_license_status_unavailable}</p>
        <Button type="button" size="sm" loading={connection.isFetching} onClick={() => void connection.refetch()}>
          {lang === "ru" ? "Повторить проверку" : "Retry verification"}
        </Button>
      </section>
    );
  }

  return (
    <section id="task-github" aria-labelledby={titleId} className="space-y-3 rounded-xl border border-gray-200 bg-white p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="text-sm font-semibold text-gray-900">GitHub</h3>
        {login && <span className="text-xs text-gray-600">{copy.connected} @{login}</span>}
      </div>
      {connection.isPending && <p role="status" className="text-sm text-gray-600">{copy.loading}</p>}
      {connection.data && !connection.data.licensed && !connection.data.enabled && (
        <p role="status" className="text-sm text-gray-600">{copy.disabled}</p>
      )}
      {connection.data?.enabled && !connection.data.licensed && <a className="text-sm font-medium underline"
        href="https://queviflow.ru/#pricing" target="_blank" rel="noreferrer">
        {lang === "ru" ? "Тариф QueviFlow Plus" : "QueviFlow Plus plan"}
      </a>}
      {!active.length && connectPrompt}
      {connection.data?.licensed && device && (
        <div className="space-y-2 rounded-lg border border-gray-200 p-3 text-sm">
          <p>{copy.deviceHint}</p>
          <code className="inline-block rounded border border-gray-200 px-2 py-1 font-semibold">
            {device.user_code}
          </code>
          <div className="flex flex-wrap items-center gap-2">
            <a href="https://github.com/login/device" target="_blank" rel="noreferrer"
              className="text-sm font-medium text-brand-700 underline">{copy.openGitHub}</a>
            <Button size="sm" type="button" loading={poll.isPending}
              onClick={() => poll.mutate(device.challenge)}>{copy.confirm}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={poll.isPending}
              onClick={() => { poll.reset(); setDevice(null); }}>{copy.cancel}</Button>
          </div>
          {poll.data && !poll.data.login && <p role="status" className="text-gray-600">{copy.waiting}</p>}
        </div>
      )}
      {login && (
        <div className="space-y-2">
          <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            pull.reset();
            if (repository && !pending) create.mutate(repository);
          }}>
            {!!available.length && (
              <Select id={titleId + "-repo"} label={copy.repository} value={repository}
                onChange={(event) => setRepository(event.target.value)} required>
                <option value="">{copy.chooseRepo}</option>
                {available.map((repo) => (
                  <option key={repo.full_name} value={repo.full_name}>{repo.full_name}</option>
                ))}
              </Select>
            )}
            {repositories.isPending && <p role="status" className="text-sm text-gray-600">{copy.loadingRepos}</p>}
            {repositories.isSuccess && !available.length && !active.length && (
              <p className="text-sm text-gray-600">{copy.noRepos}</p>
            )}
            <div className="flex flex-wrap gap-2">
              {!!available.length && <Button size="sm" type="submit"
                disabled={!repository || pending} loading={create.isPending}>{copy.createBranch}</Button>}
              <Button size="sm" type="button" variant="ghost" disabled={pending}
                onClick={() => disconnect.mutate()}>{copy.disconnect}</Button>
            </div>
          </form>
        </div>
      )}
      {!!active.length && <ul className="space-y-2">
        {active.map((branch) => {
          const repoUrl = "https://github.com/" + branch.repository;
          return (
            <li key={branch.id} className="space-y-2 rounded-lg border border-gray-200 p-2.5 text-sm">
              <p className="break-all font-medium">{branch.repository}</p>
              <p className="text-xs text-gray-600">
                {copy.base} <code>{branch.base}</code> · @{branch.created_by}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a className="text-brand-700 underline" href={repoUrl + "/tree/" + branch.branch}
                  target="_blank" rel="noreferrer">{copy.openBranch}</a>
                {branch.pull_number !== null ? (
                  <a className="font-medium text-brand-700 underline" href={repoUrl + "/pull/" + branch.pull_number}
                    target="_blank" rel="noreferrer">PR #{branch.pull_number}{branch.pull_author && " · @" + branch.pull_author}</a>
                ) : login && (
                  <Button size="sm" type="button" variant="secondary" disabled={pending}
                    loading={pull.isPending && pull.variables === branch.id}
                    onClick={() => { create.reset(); pull.mutate(branch.id); }}>{copy.createPull}</Button>
                )}
                {login && <Button size="sm" type="button" variant="secondary" disabled={pending}
                  loading={review.isPending && review.variables === branch.id}
                  onClick={() => review.mutate(branch.id)}>
                  {branch.rule_review ? copy.rules.recheck : copy.rules.run}
                </Button>}
              </div>
              <TaskBranchReviews branch={branch} repoUrl={repoUrl} onOpenTask={onOpenTask} />
            </li>
          );
        })}
      </ul>}
      {active.length > 0 && connectPrompt}
      {firstError && <p role="alert" className="text-sm text-red-700">{gitHubError(copy, firstError)}</p>}
    </section>
  );
}
