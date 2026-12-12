const repository = "DianaDorozhAI/queviflow-app";
const releaseUrl = "https://github.com/" + repository + "/releases";
const latestUrl = "https://api.github.com/repos/" + repository + "/releases/latest";
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function isNewer(candidate, current) {
  const [installed, prerelease] = current.split("-");
  if (!versionPattern.test(installed) || !versionPattern.test(candidate)) return false;
  const parts = installed.split(".").map(Number);
  for (const [index, value] of candidate.split(".").map(Number).entries()) {
    if (value !== parts[index]) return value > parts[index];
  }
  return Boolean(prerelease);
}

function selectRelease(release, current, platform, arch) {
  const version = release.tag_name?.match(/^v(.+)$/)?.[1];
  if (release.draft !== false || release.prerelease !== false || !versionPattern.test(version)) {
    throw new Error("Invalid stable release");
  }
  if (!isNewer(version, current)) return { current, status: "current" };

  const targets = {
    "win32-x64": "win-x64.exe",
    "darwin-x64": "mac-x64.dmg",
    "darwin-arm64": "mac-arm64.dmg",
  };
  const target = targets[platform + "-" + arch];
  const name = "QueviFlow-" + version + "-" + target;
  const download = releaseUrl + "/download/v" + version + "/" + name;
  const available = target && release.assets.some(asset =>
    asset.state === "uploaded" && asset.name === name && asset.browser_download_url === download
  );
  if (!available) return { current, version, status: "unavailable" };
  return {
    current, version, status: "available", download,
    notes: typeof release.body === "string" ? release.body.slice(0, 12000) : "",
  };
}

async function checkUpdates(current) {
  const response = await fetch(latestUrl, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "QueviFlow-Desktop" },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Could not check for updates");
  return selectRelease(await response.json(), current, process.platform, process.arch);
}

module.exports = { checkUpdates, selectRelease, releaseUrl };
