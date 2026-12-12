const { app, BrowserWindow, dialog, net, protocol, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { pathToFileURL } = require("node:url");
const desktopPackage = require("./package.json");
const { checkUpdates, releaseUrl } = require("./updates.cjs");

const scheme = "queflow";
const workspaceUrl = "queflow://app";
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
].join("; ");
const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, "dist");

protocol.registerSchemesAsPrivileged([{
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

const profileOption = app.commandLine.getSwitchValue("user-data-dir");
// Use the original desktop storage directory so upgrades keep local data and sign-in.
const profile = profileOption
  ? path.resolve(profileOption)
  : path.join(app.getPath("appData"), "queflow-desktop");
fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath("userData", profile);
app.setPath("sessionData", profile);

let window;
let backend;
let shutdown;
let quitting = false;
let updateDownload;
let updateRequest = 0;

function isWorkspace(url) {
  const parsed = URL.parse(url);
  return parsed?.protocol === `${scheme}:` && parsed.host === "app"
    && !parsed.username && !parsed.password;
}

function readKeys(profile) {
  const file = path.join(profile, "desktop-keys.json");
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));

  const keys = {
    sessionKey: randomBytes(48).toString("base64"),
    modelKey: randomBytes(32).toString("base64"),
  };
  const staging = `${file}.tmp`;
  fs.writeFileSync(staging, JSON.stringify(keys), { mode: 0o600 });
  fs.renameSync(staging, file);
  return keys;
}

function startBackend(transportKey) {
  const profile = app.getPath("userData");
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const keys = readKeys(profile);
  const executable = process.platform === "win32" ? "queflow-api.exe" : "queflow-api";
  const stderr = fs.openSync(path.join(profile, "backend.log"), "w", 0o600);
  try {
    backend = spawn(path.join(resources, "backend", executable), [profile], {
      cwd: resources,
      stdio: ["pipe", "pipe", stderr],
      windowsHide: true,
    });
  } finally {
    fs.closeSync(stderr);
  }
  // Credentials go through the inherited pipe. Closing it also stops the
  // backend if the desktop process exits unexpectedly.
  backend.stdin.on("error", () => {});
  backend.stdin.write(JSON.stringify({
    ...keys, transportKey,
    githubClientId: process.env.QUEFLOW_GITHUB_CLIENT_ID || desktopPackage.githubClientId,
    githubLicensePublicKey:
      process.env.QUEFLOW_GITHUB_LICENSE_PUBLIC_KEY || desktopPackage.githubLicensePublicKey,
  }) + "\n");

  return new Promise((resolve, reject) => {
    const endpoint = readline.createInterface({ input: backend.stdout });
    const timer = setTimeout(() => reject(new Error("Local API start timed out")), 90_000);
    backend.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    backend.once("close", code => {
      clearTimeout(timer);
      reject(new Error(`Local API stopped (${code})`));
      if (window && !quitting) {
        dialog.showErrorBox("QueviFlow", "The local QueviFlow service stopped. Open QueviFlow again.");
        app.quit();
      }
    });
    endpoint.on("line", line => {
      let port;
      try {
        ({ port } = JSON.parse(line));
      } catch {
        return;
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) return;
      clearTimeout(timer);
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function installProtocol(api, transportKey) {
  const web = path.join(resources, "web");
  protocol.handle(scheme, async request => {
    if (!isWorkspace(request.url)) return new Response(null, { status: 404 });
    const url = new URL(request.url);
    if (url.pathname === "/desktop/updates" && request.method === "GET") {
      const requestId = ++updateRequest;
      const current = app.getVersion();
      const headers = { "Cache-Control": "no-store" };
      try {
        const update = await checkUpdates(current);
        // A previous page may still be waiting for its response after a reload.
        if (requestId === updateRequest) updateDownload = update.download;
        return Response.json(update, { headers });
      } catch {
        return Response.json({ current, status: "error" }, { headers });
      }
    }
    if (url.pathname.startsWith("/api/")) {
      const headers = new Headers({ "X-Queflow-Desktop": transportKey });
      for (const name of ["content-type", "x-auth-token"]) {
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      }
      try {
        const response = await fetch(api + url.pathname.slice(4) + url.search, {
          method: request.method,
          headers,
          body: ["GET", "HEAD"].includes(request.method) ? undefined : await request.arrayBuffer(),
          redirect: "manual",
          signal: request.signal,
        });
        if (response.status >= 300 && response.status < 400) {
          return new Response(null, { status: 502 });
        }
        // Chromium must never execute a download as active content on this origin.
        const outputHeaders = new Headers(response.headers);
        outputHeaders.set("Content-Security-Policy", "sandbox; default-src 'none'");
        outputHeaders.set("X-Content-Type-Options", "nosniff");
        return new Response(response.body, { status: response.status, headers: outputHeaders });
      } catch {
        return new Response(JSON.stringify({ detail: "QueviFlow's local service is unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    if (request.method !== "GET") return new Response(null, { status: 405 });
    let relative;
    try {
      relative = decodeURIComponent(url.pathname).slice(1);
    } catch {
      return new Response(null, { status: 400 });
    }
    const target = path.resolve(web, relative);
    const inside = path.relative(web, target);
    if (inside.startsWith("..") || path.isAbsolute(inside) || relative.includes("\\")
      || relative.includes(":") || relative.includes("\0")) {
      return new Response(null, { status: 404 });
    }
    const entry = fs.statSync(target, { throwIfNoEntry: false })?.isFile()
      ? target : path.extname(relative) ? null : path.join(web, "index.html");
    if (!entry) return new Response(null, { status: 404 });
    const response = await net.fetch(pathToFileURL(entry).href);
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", contentSecurityPolicy);
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, { status: response.status, headers });
  });
}

function openWorkspace() {
  window = new BrowserWindow({
    title: "QueviFlow",
    width: 1360,
    height: 900,
    minWidth: 700,
    minHeight: 540,
    show: false,
    icon: path.join(resources, "web", "queflow-mark.png"),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    const target = URL.parse(url);
    if (!target || target.username || target.password) return { action: "deny" };
    const github = target.origin === "https://github.com" && (
      target.pathname === "/login/device"
      || /^\/[a-z\d_.-]+\/[a-z\d_.-]+\/(?:pull\/\d+|tree\/queflow\/[a-f0-9]{32})$/i.test(target.pathname)
    );
    if (github || target.href === "https://queviflow.ru/#pricing"
      || target.href === "https://queviflow.ru/#international-payment"
      || target.href === releaseUrl || target.href === updateDownload) {
      void shell.openExternal(target.href).catch(() => {});
    }
    return { action: "deny" };
  });
  window.webContents.on("will-frame-navigate", details => {
    // Block direct navigations to the backend namespace, including /api/docs.
    if (!isWorkspace(details.url) || new URL(details.url).pathname.startsWith("/api/")) {
      details.preventDefault();
    }
  });
  window.on("closed", () => { window = undefined; });
  window.once("ready-to-show", () => window?.show());
  return window.loadURL(`${workspaceUrl}/auth`);
}

function focusWorkspace() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.focus();
}

async function start() {
  const transportKey = randomBytes(32).toString("hex");
  const api = await startBackend(transportKey);
  installProtocol(api, transportKey);
  const allowsAudio = (permission, origin, types) =>
    permission === "media" && isWorkspace(origin) && types.length > 0
    && types.every(type => type === "audio");
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowsAudio(permission, contents.getURL(), details.mediaTypes ?? []));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin, details) => (
    allowsAudio(permission, origin, [details.mediaType])
  ));
  await openWorkspace();
  app.on("activate", () => {
    if (!window) openWorkspace().catch(showStartError);
  });
}

function showStartError(error) {
  console.error(error);
  const log = path.join(app.getPath("userData"), "backend.log");
  dialog.showErrorBox("QueviFlow", `QueviFlow could not start. Local service log:\n${log}`);
  app.quit();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", focusWorkspace);
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("before-quit", event => {
    quitting = true;
    if (shutdown || !backend || backend.exitCode !== null || backend.signalCode !== null) return;
    event.preventDefault();
    shutdown = new Promise(resolve => {
      const timer = setTimeout(() => backend.kill(), 8_000);
      backend.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      backend.stdin.end();
    });
    shutdown.then(() => app.quit());
  });
  app.whenReady().then(start).catch(showStartError);
}
