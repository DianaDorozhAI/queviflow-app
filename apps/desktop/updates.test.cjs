const assert = require("node:assert/strict");
const { test } = require("node:test");
const { selectRelease, releaseUrl } = require("./updates.cjs");

function release(version = "0.5.10") {
  const assets = ["win-x64.exe", "mac-arm64.dmg", "mac-x64.dmg"].map(suffix => {
    const name = "QueviFlow-" + version + "-" + suffix;
    return { name, state: "uploaded", browser_download_url: releaseUrl + "/download/v" + version + "/" + name };
  });
  return { tag_name: "v" + version, prerelease: false, draft: false, body: "Changes", assets };
}

test("offer only a newer stable installer for this platform", () => {
  for (const [platform, arch, suffix] of [
    ["win32", "x64", "win-x64.exe"],
    ["darwin", "arm64", "mac-arm64.dmg"],
    ["darwin", "x64", "mac-x64.dmg"],
  ]) {
    const result = selectRelease(release(), "0.5.9", platform, arch);
    assert.equal(result.status, "available");
    assert.equal(result.notes, "Changes");
    assert.equal(result.download, releaseUrl + "/download/v0.5.10/QueviFlow-0.5.10-" + suffix);
  }
  for (const current of ["0.5.10", "0.6.0", "1.0.0"]) {
    assert.equal(selectRelease(release(), current, "win32", "x64").status, "current");
  }
  assert.equal(selectRelease(release(), "0.5.10-test.1", "win32", "x64").status, "available");
});

test("ignore drafts, prereleases, incomplete uploads and unexpected download destinations", () => {
  const check = data => selectRelease(data, "0.5.1", "win32", "x64");
  assert.throws(() => check({ ...release(), draft: true }));
  assert.throws(() => check({ ...release(), prerelease: true }));
  assert.throws(() => check(release("0.6.0-rc.1")));
  const data = release();
  data.assets[0].state = "starter";
  assert.equal(check(data).status, "unavailable");
  data.assets[0].state = "uploaded";
  data.assets[0].browser_download_url = "https://example.com/installer.exe";
  assert.equal(check(data).status, "unavailable");
  assert.equal(check({ ...data, assets: [] }).status, "unavailable");
  assert.equal(selectRelease(release(), "0.5.1", "linux", "x64").status, "unavailable");
});
