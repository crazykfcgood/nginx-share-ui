import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import {
  apiUrl,
  breadcrumbItems,
  buildSearchIndex,
  entriesForView,
  entryLocation,
  fileInfo,
  filterEntries,
  formatSize,
  iconUrl,
  normalizePath,
  parentPath,
  parseListing,
  readLayoutPreference,
  saveLayoutPreference,
  sortEntries,
  startApp,
  statusCopy,
} from "./app.js";

const execFile = promisify(execFileCallback);

const entries = [
  { name: "tool-10.exe", type: "file", size: 1048576, mtime: "2026-07-29T10:00:00Z" },
  { name: "Office", type: "directory", mtime: "2026-07-28T10:00:00Z" },
  { name: "tool-2.exe", type: "file", size: 2048, mtime: "2026-07-27T10:00:00Z" },
  { name: "Developers", type: "directory", mtime: "2026-07-26T10:00:00Z" },
];

test("normalizes safe paths and rejects parent paths", () => {
  assert.equal(normalizePath("Windows//Tools"), "/Windows/Tools/");
  assert.equal(normalizePath("/Windows/./Tools/"), "/Windows/Tools/");
  assert.equal(normalizePath(""), "/");
  assert.throws(() => normalizePath("/Windows/../secret/"), /parent path/);
});

test("builds API and icon URLs and parent paths", () => {
  assert.equal(apiUrl("/"), "/api/");
  assert.equal(apiUrl("/开发 工具/Node.js/"), "/api/%E5%BC%80%E5%8F%91%20%E5%B7%A5%E5%85%B7/Node.js/");
  assert.equal(
    iconUrl("/办公 软件/", "WeChat Setup.exe", "2026-07-29T10:00:00Z"),
    "/icons/%E5%8A%9E%E5%85%AC%20%E8%BD%AF%E4%BB%B6/WeChat%20Setup.exe.png?v=2026-07-29T10%3A00%3A00Z",
  );
  assert.throws(() => iconUrl("/Windows/../secret/", "setup.exe"), /parent path/);
  assert.equal(parentPath("/Windows/Tools/"), "/Windows/");
  assert.equal(parentPath("/"), "/");
});

test("sorts directories first without mutating entries", () => {
  assert.deepEqual(sortEntries(entries).map(({ name }) => name), ["Developers", "Office", "tool-2.exe", "tool-10.exe"]);
  assert.deepEqual(entries.map(({ name }) => name), ["tool-10.exe", "Office", "tool-2.exe", "Developers"]);
});

test("filters entries case-insensitively", () => {
  assert.deepEqual(filterEntries(entries, "OFF").map(({ name }) => name), ["Office"]);
  assert.deepEqual(filterEntries(entries, " off ").map(({ name }) => name), ["Office"]);
  assert.equal(filterEntries(entries, ""), entries);
});

test("formats entry locations and filters software-center views", () => {
  assert.equal(entryLocation({ path: "/办公软件/归档/" }), "办公软件 / 归档");
  assert.equal(entryLocation({ path: "/" }), "首页");
  assert.deepEqual(entriesForView(entries, "apps").map(({ name }) => name), ["tool-10.exe", "tool-2.exe"]);
  assert.deepEqual(entriesForView(entries, "categories").map(({ name }) => name), ["Office", "Developers"]);
  assert.equal(entriesForView(entries, "home"), entries);
});

test("loads and stores the app layout preference safely", () => {
  const values = new Map([["nginx-file-ui-layout", "list"]]);
  const storage = {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
  };

  assert.equal(readLayoutPreference(storage), "list");
  saveLayoutPreference("grid", storage);
  assert.equal(values.get("nginx-file-ui-layout"), "grid");
  values.set("nginx-file-ui-layout", "invalid");
  assert.equal(readLayoutPreference(storage), "grid");
  assert.equal(readLayoutPreference({ getItem() { throw new Error("blocked"); } }), "grid");
  const localStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() { throw new Error("blocked"); },
    });
    assert.equal(readLayoutPreference(), "grid");
    assert.doesNotThrow(() => saveLayoutPreference("list"));
  } finally {
    if (localStorageDescriptor) Object.defineProperty(globalThis, "localStorage", localStorageDescriptor);
    else delete globalThis.localStorage;
  }
  assert.doesNotThrow(() => saveLayoutPreference("list", {
    setItem() { throw new Error("blocked"); },
  }));
});

test("presents file metadata and sizes", () => {
  assert.deepEqual(fileInfo("Visual Studio Code.exe"), {
    title: "Visual Studio Code",
    badge: "VS",
    kind: "应用安装包",
    extension: "EXE",
  });
  assert.equal(fileInfo("archive.tar.gz").title, "archive.tar");
  assert.equal(fileInfo("README").extension, "FILE");
  assert.equal(fileInfo("README").kind, "文件");
  assert.equal(fileInfo("archive.zip").kind, "压缩文件");
  assert.equal(fileInfo("disk.dmg").kind, "磁盘映像");
  assert.equal(fileInfo("package.deb").kind, "软件包");
  assert.equal(formatSize(0), "0 B");
  assert.equal(formatSize(2048), "2 KB");
  assert.equal(formatSize(1048576), "1 MB");
});

test("uses two characters for a single Unicode title word badge", () => {
  assert.equal(fileInfo("开发工具.zip").badge, "开发");
});

test("presents dotfiles and unusual names safely", () => {
  assert.deepEqual(fileInfo(".env"), { title: ".env", badge: "EN", kind: "文件", extension: "FILE" });
  assert.deepEqual(fileInfo("file."), { title: "file.", badge: "FI", kind: "文件", extension: "FILE" });
  assert.equal(fileInfo("---.zip").badge, "?");
  assert.ok([...fileInfo("ßa.zip").badge].length <= 2);
});

test("validates autoindex listings", () => {
  const listing = [{ name: "Tools", type: "directory" }];
  assert.equal(parseListing(listing), listing);
  assert.throws(() => parseListing({ name: "Tools" }), /JSON array/);
  assert.throws(() => parseListing([{ name: 1, type: "file" }]), /invalid entry/);
  assert.throws(() => parseListing([{ name: "readme.txt", type: null }]), /invalid entry/);
});

test("builds breadcrumb items from a normalized path", () => {
  assert.deepEqual(breadcrumbItems("/Windows/开发工具/"), [
    { label: "首页", path: "/" },
    { label: "Windows", path: "/Windows/" },
    { label: "开发工具", path: "/Windows/开发工具/" },
  ]);
});

test("provides localized request status messages", () => {
  assert.match(statusCopy(403), /权限/);
  assert.match(statusCopy(404), /不存在/);
  assert.match(statusCopy(500), /500/);
  assert.match(statusCopy(), /连接/);
});

test("builds a case-insensitive search index across subdirectories", async () => {
  const listings = new Map([
    ["/", [{ name: "办公软件", type: "directory" }]],
    ["/办公软件/", [
      { name: "WeChatWin_4.1.12.exe", type: "file", size: 200 },
      { name: "归档", type: "directory" },
    ]],
    ["/办公软件/归档/", [{ name: "WeChat_3.9.exe", type: "file", size: 100 }]],
  ]);
  const requested = [];
  const index = await buildSearchIndex(async (path) => {
    requested.push(path);
    return listings.get(path);
  });

  assert.deepEqual(requested, ["/", "/办公软件/", "/办公软件/归档/"]);
  assert.deepEqual(
    filterEntries(index, "WECHAT").map(({ name, path }) => ({ name, path })),
    [
      { name: "WeChatWin_4.1.12.exe", path: "/办公软件/" },
      { name: "WeChat_3.9.exe", path: "/办公软件/归档/" },
    ],
  );
});

test("bounds recursive search depth, directories, and entries", async () => {
  const tree = new Map([
    ["/", [{ name: "a", type: "directory" }, { name: "one.exe", type: "file" }]],
    ["/a/", [{ name: "b", type: "directory" }, { name: "two.exe", type: "file" }]],
    ["/a/b/", [{ name: "three.exe", type: "file" }]],
  ]);
  const fetchDirectory = async (path) => tree.get(path) ?? [];

  await assert.rejects(
    buildSearchIndex(fetchDirectory, { maxDepth: 1, maxDirectories: 10, maxEntries: 10 }),
    (error) => error?.name === "SearchLimitError" && /depth/.test(error.message),
  );
  await assert.rejects(
    buildSearchIndex(fetchDirectory, { maxDepth: 10, maxDirectories: 1, maxEntries: 10 }),
    (error) => error?.name === "SearchLimitError" && /directories/.test(error.message),
  );
  await assert.rejects(
    buildSearchIndex(fetchDirectory, { maxDepth: 10, maxDirectories: 10, maxEntries: 1 }),
    (error) => error?.name === "SearchLimitError" && /entries/.test(error.message),
  );
});

test("keeps pending loads isolated and renders navigable breadcrumbs", async (t) => {
  class FakeNode {
    constructor(tag, ownerDocument) {
      this.tagName = tag;
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.attributes = {};
      this.listeners = {};
      this.className = "";
      this._text = "";
      this._disabled = false;
      this.value = "";
      this.hidden = false;
    }

    get classList() {
      return {
        toggle: (name, force) => {
          const names = new Set(this.className.split(/\s+/).filter(Boolean));
          if (force) names.add(name);
          else names.delete(name);
          this.className = [...names].join(" ");
        },
      };
    }

    get disabled() {
      return this._disabled;
    }

    set disabled(value) {
      this._disabled = value;
      if (value && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
    }

    get textContent() {
      return this._text + this.children.map((child) => child.textContent ?? "").join("");
    }

    set textContent(value) {
      this._text = String(value);
      this.children = [];
    }

    append(...children) {
      this.children.push(...children);
    }

    replaceChildren(...children) {
      this._text = "";
      this.children = children;
    }

    addEventListener(type, listener) {
      this.listeners[type] = listener;
    }

    emit(type, event = {}) {
      return this.listeners[type]?.({ button: 0, preventDefault() {}, ...event });
    }

    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }

    getAttribute(name) {
      return this.attributes[name];
    }

    removeAttribute(name) {
      delete this.attributes[name];
    }

    cloneNode(deep) {
      const clone = new FakeNode(this.tagName, this.ownerDocument);
      clone._text = this._text;
      if (deep) clone.children = this.children.map((child) => child.cloneNode(true));
      return clone;
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    set href(value) {
      this._href = String(value);
    }

    get href() {
      return this._href;
    }
  }

  const ids = [
    "search", "breadcrumbs", "hero", "status", "category-section", "categories", "category-count",
    "app-section", "apps", "app-count", "skeleton-template", "content",
  ];
  const document = {
    activeElement: null,
    createElement(tag) {
      return new FakeNode(tag, this);
    },
    createTextNode(text) {
      const node = new FakeNode("#text", this);
      node.textContent = text;
      return node;
    },
    getElementById(id) {
      return this.nodes[id];
    },
    querySelectorAll(selector) {
      if (selector === "[data-view]") return this.views;
      if (selector === "[data-layout]") return this.layouts;
      return [];
    },
  };
  document.nodes = Object.fromEntries(ids.map((id) => [id, new FakeNode("div", document)]));
  document.nodes["result-context"] = new FakeNode("p", document);
  document.views = ["home", "apps", "categories"].map((view) => {
    const node = new FakeNode("button", document);
    node.setAttribute("data-view", view);
    node.className = view === "home" ? "nav-item is-active" : "nav-item";
    return node;
  });
  document.layouts = ["grid", "list"].map((layout) => {
    const node = new FakeNode("button", document);
    node.setAttribute("data-layout", layout);
    node.setAttribute("aria-pressed", layout === "grid" ? "true" : "false");
    node.className = layout === "grid" ? "layout-button is-active" : "layout-button";
    return node;
  });
  document.nodes["skeleton-template"].content = new FakeNode("#fragment", document);
  document.nodes["skeleton-template"].content.append(new FakeNode("skeleton", document));

  const location = { href: "https://example.test/?path=/", search: "?path=/" };
  const setLocation = (value) => {
    const url = new URL(value, location.href);
    location.href = url.href;
    location.search = url.search;
  };
  const windowListeners = {};
  const requests = [];
  const fetch = (url, options) => new Promise((resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    requests.push({ url, options, resolve });
  });
  const waitForRequests = async (count) => {
    for (let turns = 0; requests.length < count && turns < 100; turns += 1) await new Promise(setImmediate);
    assert.ok(
      requests.length >= count,
      `expected ${count} requests, saw ${requests.length}: ${requests.map(({ url }) => url).join(", ")}`,
    );
  };
  const layoutValues = new Map([["nginx-file-ui-layout", "list"]]);
  const localStorage = {
    getItem: (key) => layoutValues.get(key),
    setItem: (key, value) => layoutValues.set(key, value),
  };
  const globals = { document, location, fetch, localStorage };
  const historyUrls = [];
  const globalNames = [...Object.keys(globals), "history", "addEventListener"];
  const originals = Object.fromEntries(globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.entries(globals).forEach(([name, value]) => Object.defineProperty(globalThis, name, { configurable: true, value }));
  Object.defineProperty(globalThis, "history", {
    configurable: true,
    value: {
      pushState(_state, _unused, url) {
        historyUrls.push(new URL(url, location.href).href);
        setLocation(url);
      },
      replaceState(_state, _unused, url) {
        setLocation(url);
      },
    },
  });
  Object.defineProperty(globalThis, "addEventListener", {
    configurable: true,
    value(type, listener) {
      windowListeners[type] = listener;
    },
  });
  t.after(() => {
    for (const name of globalNames) {
      const descriptor = originals[name];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  startApp();
  const layout = (name) => document.layouts.find((node) => node.getAttribute("data-layout") === name);
  assert.match(document.nodes.apps.className, /is-list-view/);
  assert.equal(layout("grid").getAttribute("aria-pressed"), "false");
  assert.equal(layout("list").getAttribute("aria-pressed"), "true");
  assert.doesNotMatch(layout("grid").className, /is-active/);
  assert.match(layout("list").className, /is-active/);
  layout("grid").emit("click");
  assert.doesNotMatch(document.nodes.apps.className, /is-list-view/);
  assert.equal(layoutValues.get("nginx-file-ui-layout"), "grid");
  assert.equal(layout("grid").getAttribute("aria-pressed"), "true");
  assert.equal(layout("list").getAttribute("aria-pressed"), "false");
  assert.match(layout("grid").className, /is-active/);
  assert.doesNotMatch(layout("list").className, /is-active/);
  const search = document.nodes.search;
  const status = document.nodes.status;
  const loading = status.children[1];
  assert.equal(search.disabled, true);
  search.value = "stale query";
  search.emit("input");
  assert.equal(status.children[1], loading);

  let resolveFirstJson;
  requests[0].resolve({
    ok: true,
    json: () => new Promise((resolve) => {
      resolveFirstJson = resolve;
    }),
  });
  await Promise.resolve();
  assert.equal(typeof resolveFirstJson, "function");

  setLocation("https://example.test/?path=/Second/");
  const secondLoad = windowListeners.popstate();
  assert.equal(requests[0].options.signal.aborted, true);
  requests[1].resolve({
    ok: true,
    async json() {
      return [
        { name: "Second.exe", type: "file", size: 2048 },
        { name: "Notes.txt", type: "file", size: 12 },
      ];
    },
  });
  await secondLoad;
  resolveFirstJson([{ name: "Stale.exe", type: "file" }]);
  await Promise.resolve();

  assert.equal(search.disabled, false);
  assert.equal(search.value, "");
  assert.match(document.nodes.apps.textContent, /Second/);
  const homeView = document.views.find((node) => node.getAttribute("data-view") === "home");
  assert.equal(homeView.getAttribute("aria-current"), undefined);
  assert.doesNotMatch(homeView.className, /is-active/);
  const textCard = document.nodes.apps.children.find((card) => card.textContent.includes("Notes"));
  const [textIcon] = textCard.children;
  assert.equal(textIcon.children.length, 1);
  assert.equal(textIcon.children[0].tagName, "span");
  assert.equal(textIcon.children[0].hidden, false);
  assert.doesNotMatch(document.nodes.apps.textContent, /Stale/);
  const renderedCard = document.nodes.apps.children[0];
  const requestCount = requests.length;
  const historyCount = historyUrls.length;
  layout("list").emit("click");
  assert.equal(document.nodes.apps.children[0], renderedCard);
  assert.equal(requests.length, requestCount);
  assert.equal(historyUrls.length, historyCount);

  const view = (name) => document.views.find((node) => node.getAttribute("data-view") === name);
  const firstAppsRun = view("apps").emit("click");
  const indexRootRequest = requests.at(-1);
  const categoriesRun = view("categories").emit("click");
  const categoriesRootRequest = requests.at(-1);
  categoriesRootRequest.resolve({
    ok: true,
    async json() {
      return [
        { name: "Office", type: "directory" },
        { name: "Office.exe", type: "file", size: 100 },
        { name: "办公软件", type: "directory" },
      ];
    },
  });
  await categoriesRun;
  assert.match(document.nodes.categories.textContent, /Office/);
  assert.equal(document.nodes["app-section"].hidden, true);
  assert.equal(document.nodes["result-context"].textContent, "全部分类");
  assert.equal(document.nodes.breadcrumbs.textContent, "");
  assert.match(view("categories").className, /is-active/);
  assert.equal(view("categories").getAttribute("aria-current"), "page");
  assert.equal(new URL(historyUrls.at(-1)).searchParams.get("view"), "categories");

  const appsRun = view("apps").emit("click");
  indexRootRequest.resolve({
    ok: true,
    async json() {
      return [
        { name: "Office", type: "directory" },
        { name: "Office.exe", type: "file", size: 100 },
        { name: "办公软件", type: "directory" },
      ];
    },
  });
  await waitForRequests(5);
  assert.equal(requests.length, 5, "reopening apps keeps the interrupted index usable");
  requests.findLast(({ url }) => url === "/api/Office/").resolve({
    ok: true,
    async json() {
      return [];
    },
  });
  await waitForRequests(6);
  requests.findLast(({ url }) => url === apiUrl("/办公软件/")).resolve({
    ok: true,
    async json() {
      return [{ name: "WeChatWin_4.1.12.exe", type: "file", size: 200 }];
    },
  });
  await firstAppsRun;
  await appsRun;
  assert.equal(document.nodes.apps.children[0].download, "Office.exe");
  assert.equal(document.nodes["result-context"].textContent, "全部软件");
  assert.equal(document.nodes.breadcrumbs.textContent, "");
  assert.equal(new URL(historyUrls.at(-1)).searchParams.get("view"), "apps");

  setLocation("https://example.test/?path=/&view=categories");
  const categoriesPop = windowListeners.popstate();
  assert.match(view("categories").className, /is-active/);
  requests.findLast(({ url }) => url === "/api/").resolve({
    ok: true,
    async json() {
      return [{ name: "Office", type: "directory" }, { name: "Office.exe", type: "file", size: 100 }];
    },
  });
  await categoriesPop;

  search.value = "OFFICE";
  await search.emit("input");
  assert.match(document.nodes.categories.textContent, /Office/);
  assert.match(document.nodes.apps.textContent, /Office/);

  setLocation("https://example.test/?path=/&view=apps");
  const appsPop = windowListeners.popstate();
  assert.match(view("apps").className, /is-active/);
  await appsPop;
  assert.equal(document.nodes["result-context"].textContent, "全部软件");

  setLocation("https://example.test/?path=/Third/&view=apps");
  const deepApps = windowListeners.popstate();
  assert.equal(new URL(location.href).searchParams.get("path"), "/");
  assert.match(view("apps").className, /is-active/);
  await deepApps;

  setLocation("https://example.test/?path=/Third/&view=categories");
  const deepCategories = windowListeners.popstate();
  assert.equal(new URL(location.href).searchParams.get("path"), "/");
  assert.match(view("categories").className, /is-active/);
  requests.findLast(({ url }) => url === "/api/").resolve({
    ok: true,
    async json() {
      return [{ name: "Office", type: "directory" }];
    },
  });
  await deepCategories;

  const homeRun = view("home").emit("click");
  requests.findLast(({ url }) => url === "/api/").resolve({
    ok: true,
    async json() {
      return [{ name: "Office.exe", type: "file", size: 100 }];
    },
  });
  await homeRun;
  assert.equal(homeView.getAttribute("aria-current"), "page");
  assert.match(homeView.className, /is-active/);
  assert.equal(document.nodes["result-context"].textContent, "");
  assert.equal(new URL(historyUrls.at(-1)).searchParams.has("view"), false);

  search.value = "WECHAT";
  const searchRun = search.emit("input");
  assert.match(status.textContent, /正在搜索整个软件库/);

  await searchRun;

  assert.match(document.nodes.apps.textContent, /WeChatWin_4\.1\.12/);
  assert.equal(
    document.nodes.apps.children[0].href,
    "/api/%E5%8A%9E%E5%85%AC%E8%BD%AF%E4%BB%B6/WeChatWin_4.1.12.exe",
  );
  const [icon] = document.nodes.apps.children[0].children;
  const [image, badge] = icon.children;
  assert.equal(image.tagName, "img");
  assert.equal(image.getAttribute("alt"), "");
  assert.equal(image.src, "/icons/%E5%8A%9E%E5%85%AC%E8%BD%AF%E4%BB%B6/WeChatWin_4.1.12.exe.png");
  assert.equal(badge.hidden, true);
  image.emit("error");
  assert.equal(image.hidden, true);
  assert.equal(badge.hidden, false);
  assert.match(document.nodes.apps.textContent, /办公软件/);

  search.value = "";
  await search.emit("input");
  assert.match(document.nodes.apps.textContent, /Office/);

  search.focus();
  setLocation("https://example.test/?path=/Third/");
  const thirdLoad = windowListeners.popstate();
  assert.equal(document.activeElement, null);
  requests.at(-1).resolve({
    ok: true,
    async json() {
      return [{ name: "Third.exe", type: "file" }];
    },
  });
  await thirdLoad;
  assert.equal(document.activeElement, search);

  const [home, , current] = document.nodes.breadcrumbs.children;
  assert.equal(home.tagName, "a");
  assert.equal(new URL(home.href).searchParams.get("path"), "/");
  assert.equal(current.getAttribute("aria-current"), "page");

  setLocation("https://example.test/?path=/Forbidden/");
  const failedLoad = windowListeners.popstate();
  requests.at(-1).resolve({ ok: false, status: 403 });
  await failedLoad;
  assert.equal(search.disabled, true);
  assert.match(status.textContent, /权限/);
  assert.equal(status.children.at(-1).tagName, "button");
  const errorStatus = status.textContent;
  search.value = "replace error";
  search.emit("input");
  assert.equal(status.textContent, errorStatus);
});

test("documents homepage copy customization", async () => {
  const readme = await readFile(new URL("./README.md", import.meta.url), "utf8");

  assert.match(readme, /## 自定义首页文案/);
  assert.match(readme, /<p class="eyebrow">团队软件库<\/p>/);
  assert.match(readme, /<h2 id="hero-title">查找和下载团队软件<\/h2>/);
  assert.match(readme, /集中提供经过团队整理的应用安装包和工具分类/);
  assert.match(readme, /aria-labelledby="hero-title"/);
  assert.match(readme, /不要删除.*id="hero-title"/);
  assert.match(readme, /&amp;.*&lt;.*&gt;/);
  assert.match(readme, /修改.*index\.html.*重新部署/s);
});

test("provides the accessible storefront shell", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");

  assert.match(html, /<main[^>]*\bid="content"/);
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.match(html, /<main[^>]*\bid="content"[^>]*>[\s\S]*?<h1 class="sr-only">软件中心<\/h1>/);
  assert.match(html, /<h2 id="hero-title">查找和下载团队软件<\/h2>/);
  assert.doesNotMatch(html, /<h1 id="hero-title">/);
  assert.match(html, /<input[^>]*\bid="search"[^>]*\baria-label="搜索整个软件库"/);
  assert.match(html, /\bid="breadcrumbs"/);
  assert.match(html, /\bid="categories"/);
  assert.match(html, /\bid="apps"/);
  assert.match(html, /\bid="status"[^>]*\baria-live="polite"/);
  assert.match(html, /<a class="nav-item" data-view="home" href="\/\?path=\/">/);
  assert.doesNotMatch(html, /data-view="home"[^>]*aria-current/);
  assert.match(html, /<button class="nav-item" type="button" data-view="apps">/);
  assert.match(html, /role="group" aria-label="应用显示方式"[\s\S]*data-layout="grid"[\s\S]*aria-pressed="true"[\s\S]*data-layout="list"[\s\S]*aria-pressed="false"/);
  assert.match(html, /<span aria-hidden="true">⌂<\/span>/);
  assert.match(html, /<span aria-hidden="true">▦<\/span>/);
  assert.match(html, /<script type="module" src="app\.js"><\/script>/);
});

test("uses the approved software-center shell", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  const appShell = html.match(/<div class="app-shell">\s*<aside class="sidebar">([\s\S]*?)<\/aside>\s*<div class="workspace">([\s\S]*?)<\/div>\s*<\/div>\s*<template/);
  const sidebar = appShell?.[1];
  const workspace = appShell?.[2];

  assert.ok(appShell, "wraps the sidebar and workspace in app-shell");
  assert.ok(sidebar, "includes a sidebar inside app-shell");
  assert.match(sidebar, /<a class="sidebar-brand" href="\/\?path=\/"/);
  assert.match(sidebar, /<nav class="side-nav"[^>]*>/);
  assert.match(sidebar, /<a class="nav-item" data-view="home" href="\/\?path=\/">/);
  assert.match(sidebar, /<button class="nav-item" type="button" data-view="apps">/);
  assert.match(sidebar, /<button class="nav-item" type="button" data-view="categories">/);
  assert.match(workspace, /^\s*<header class="topbar">/);
  for (const id of [
    "search", "breadcrumbs", "hero", "status", "category-section", "categories", "category-count",
    "app-section", "apps", "app-count", "skeleton-template", "content",
  ]) assert.match(html, new RegExp(`\\bid="${id}"`));
  assert.match(html, /<p id="result-context" class="result-context" aria-live="polite"><\/p>/);
  assert.match(html, /<input id="search"[^>]*placeholder="搜索应用、安装包和分类"/);
  assert.match(html, /<p class="eyebrow">团队软件库<\/p>\s*<h2 id="hero-title">查找和下载团队软件<\/h2>\s*<p>集中提供经过团队整理的应用安装包和工具分类，按需选择并直接下载。<\/p>/);
  assert.doesNotMatch(html, /下载与更新|评分|精选集合|账号|设置|窗口控制/);
});

test("includes responsive accessible storefront styles", async () => {
  const css = await readFile(new URL("./styles.css", import.meta.url), "utf8");

  assert.match(css, /@media \(max-width: 720px\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /\.skeleton/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /\.search-box:focus-within\s*\{[^}]*outline:/);
  assert.match(css, /\.app-card\s*\{[^}]*display:\s*block/);
  assert.match(css, /\.card-meta\s*\{[^}]*display:\s*flex/);
  assert.match(css, /\.app-grid\.is-list-view\s*\{[^}]*grid-template-columns:\s*1fr/);
  assert.match(css, /\.app-grid\.is-list-view\s+\.app-card\s*\{[^}]*display:\s*grid/);
  assert.match(css, /\.app-grid\.is-list-view\s+\.app-icon\s*\{[^}]*width:\s*48px[^}]*height:\s*48px/);
  assert.match(css, /\.app-grid\.is-list-view\s+\.card-location\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /@media \(max-width: 720px\)\s*\{[\s\S]*?\.app-grid\.is-list-view\s+\.card-subtitle,\s*\.app-grid\.is-list-view\s+\.card-meta\s*\{[^}]*display:\s*none/);
  assert.match(css, /\.app-badge:not\(\[hidden\]\)\s*\{[^}]*display:\s*grid/);
  assert.match(css, /\.sr-only\s*\{[^}]*position:\s*absolute[^}]*width:\s*1px[^}]*height:\s*1px[^}]*overflow:\s*hidden[^}]*white-space:\s*nowrap[^}]*\}/);
  assert.match(css, /\.hero h2\s*\{/);
  assert.doesNotMatch(css, /\.hero h1\s*\{/);
});

test("documents safe automatic package icon setup on Linux and Windows", async () => {
  const readme = await readFile(new URL("./README.md", import.meta.url), "utf8");
  const timerEnable = "systemctl enable --now nginx-file-ui-icons.timer";
  const acl = "setfacl -R -m u:nginx-file-ui-icons:rX /srv/share";
  const windowsPowerShell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

  for (const command of [
    "apt-get install -y icoutils msitools acl",
    acl,
    "find /srv/share -type d -exec setfacl -m d:u:nginx-file-ui-icons:r-x {} +",
    timerEnable,
    "systemctl show nginx-file-ui-icons.service -p Result -p ExecMainStatus",
    "schtasks.exe /Create /TN \"nginx-file-ui package icons\" /TR $taskCommand /SC MINUTE /MO 1 /RU SYSTEM /RL HIGHEST /F",
    "schtasks.exe /Run /TN \"nginx-file-ui package icons\"",
    "schtasks.exe /Query /TN \"nginx-file-ui package icons\" /V /FO LIST",
    "schtasks.exe /Query /TN \"nginx-file-ui package icons\" /XML",
    "find /srv/nginx-file-ui/icons -type f -name '*.png'",
    "http://127.0.0.1:8080/icons/<relative-path-to-a-generated.png>",
  ]) {
    assert.ok(readme.includes(command), `documents ${command}`);
  }
  assert.ok(readme.indexOf(acl) < readme.indexOf(timerEnable), "grants access before enabling the timer");
  assert.doesNotMatch(readme, /\b(?:chgrp|chmod) -R\b/);
  assert.match(readme, /location \/icons\/ \{\s*alias C:\/nginx-file-ui\/icons\/;\s*add_header Cache-Control "no-cache" always;\s*limit_except GET HEAD \{\s*deny all;/s);
  assert.doesNotMatch(readme, /\bNew-ScheduledTask(?:Action|Trigger)\b/);
  assert.doesNotMatch(readme, /WeChatWin_4\.1\.12\.exe\.png/);
  assert.match(readme, /相对于图标根目录.*每个路径段.*百分号编码.*中文.*空格/);
  assert.match(readme, /Windows.*EXE.*MSI.*Task Scheduler[\s\S]*未.*Linux|Linux[\s\S]*Windows.*EXE.*MSI.*Task Scheduler/);
  assert.ok(readme.includes(windowsPowerShell), "uses the fully qualified Windows PowerShell executable");
  const aclReset = "icacls.exe $scriptDir /reset /T";
  const aclGrant = "icacls.exe $scriptDir /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)RX' /T";
  const aclProtect = "icacls.exe $scriptDir /inheritance:r /T";
  for (const command of [aclReset, aclGrant, aclProtect, "icacls.exe $scriptDir /verify /T"]) {
    assert.ok(readme.includes(command), `documents hardened script ACL command ${command}`);
  }
  assert.ok(readme.indexOf(aclReset) < readme.indexOf(aclGrant), "clears pre-existing ACLs before granting access");
  assert.ok(readme.indexOf(aclGrant) < readme.indexOf(aclProtect), "protects the ACL after granting stable SIDs");
  assert.match(readme, /\$scriptPath\s*=\s*Join-Path\s+\$scriptDir\s+['"]generate-icons-windows\.ps1['"]/);
  assert.match(readme, /\/T.*(?:复制|脚本)|(?:复制|脚本).*\/T/);
  assert.match(readme, /if\s*\(\$LASTEXITCODE\)\s*\{\s*throw/);
  assert.match(readme, /脚本.*可信|可信.*脚本/);
  assert.match(readme, /SYSTEM[\s\S]*C:\\share[\s\S]*(?:读取|只读)[\s\S]*C:\\nginx-file-ui\\icons[\s\S]*(?:修改|写入)/);
  assert.match(readme, /自定义.*任务.*身份[\s\S]*(?:仅|最小).*权限/);
  assert.match(readme, /SoftwareRoot[\s\S]*(?:本地|local)[\s\S]*(?:UNC|\\\\server)/i);
  assert.match(readme, /固定.*本地路径|本地路径.*固定/);
  assert.match(readme, /icon-generator\.log/);
  assert.match(readme, /if\s*\(\s*Test-Path\s+-LiteralPath\s+\$logPath\s*\)\s*\{\s*Get-Content\s+-LiteralPath\s+\$logPath\s+-Tail\s+50\s*\}/);
  assert.match(readme, /Get-ChildItem C:\\nginx-file-ui\\icons -Recurse -Filter \*\.png/);
  const taskRun = "schtasks.exe /Run /TN \"nginx-file-ui package icons\"";
  const taskQuery = "schtasks.exe /Query /TN \"nginx-file-ui package icons\" /V /FO LIST";
  const pngInspect = "Get-ChildItem C:\\nginx-file-ui\\icons -Recurse -Filter *.png";
  assert.match(readme, /Get-ScheduledTaskInfo[\s\S]*LastRunTime[\s\S]*schtasks\.exe \/Run[\s\S]*Start-Sleep[\s\S]*Get-ScheduledTask[\s\S]*State\s+-eq\s+['"]Running['"]/);
  assert.match(readme, /\$deadline[\s\S]*throw\s+['"][^'"]*(?:timeout|超时)/i);
  assert.ok(readme.indexOf(taskRun) < readme.indexOf(taskQuery), "queries Last Result after the requested run");
  assert.ok(readme.indexOf(taskQuery) < readme.indexOf(pngInspect), "inspects PNGs after the final task query");
  assert.match(readme, /schtasks\.exe \/Create[^\r\n]*\/F\s*\r?\nif\s*\(\$LASTEXITCODE\)\s*\{\s*throw/);
  const taskResultGate = readme.search(/\$taskInfo\.LastTaskResult\s+-eq\s+0[\s\S]*?else\s*\{[\s\S]*?throw[^\r\n]*icon-generator\.log/);
  assert.ok(taskResultGate >= 0, "fails a nonzero completed task and points to its log");
  assert.ok(taskResultGate < readme.indexOf(pngInspect), "checks LastTaskResult before inspecting PNGs");
  assert.equal(readme.match(/add_header Cache-Control "no-cache" always;/g)?.length, 3);
  assert.match(readme, /### 升级[\s\S]*Cache-Control[\s\S]*no-cache[\s\S]*always/);
  assert.doesNotMatch(readme, /强制刷新/);
  assert.match(readme, /定时器.*完成.*普通(?:刷新|重新加载).*重新验证/);
  assert.match(readme, /### 升级[\s\S]*index\.html[\s\S]*generate-icons-linux\.sh[\s\S]*nginx-file-ui-icons\.service[\s\S]*systemctl daemon-reload[\s\S]*location \/icons\/[\s\S]*image\/png[\s\S]*nginx -t[\s\S]*(?:reload|重载)/);
  assert.match(readme, /现有.*Nginx[\s\S]*(?:PNG|image\/png)/i);
});

test("documents secure scripted deployment with an explicit software directory", async () => {
  const readme = await readFile(new URL("./README.md", import.meta.url), "utf8");
  for (const text of [
    "deploy/deploy-linux.sh",
    "--repository-url",
    "--software-root",
    "deploy-windows.ps1",
    "-RepositoryUrl",
    "-SoftwareRoot",
  ]) assert.ok(readme.includes(text), `documents ${text}`);
  assert.match(readme, /默认.*HTTP|HTTP.*默认/);
  assert.match(readme, /HTTPS[\s\S]*(?:手动|自行)/);
  assert.match(readme, /已有.*Nginx[\s\S]*(?:复用|不会重复安装)/i);
  assert.match(readme, /重复运行[\s\S]*(?:升级|更新)/);
  assert.match(readme, /软件目录[\s\S]*(?:可信|管理员)[\s\S]*(?:写入|可写)/);
});

test("includes a read-only Nginx autoindex configuration", async () => {
  const config = await readFile(new URL("./nginx.conf.example", import.meta.url), "utf8");

  assert.match(config, /pid \/tmp\/nginx-file-ui\.pid;/);
  assert.match(config, /error_log stderr;/);
  assert.match(config, /events\s*\{/);
  assert.match(config, /http\s*\{/);
  assert.match(config, /types\s*\{\s*text\/html html;\s*text\/css css;\s*application\/javascript js;\s*image\/png png;\s*\}/s);
  assert.match(config, /default_type application\/octet-stream;/);
  assert.match(config, /server\s*\{/);
  assert.match(config, /listen 8080;/);
  assert.match(config, /server_name _;/);
  assert.match(config, /root \/srv\/nginx-file-ui;/);
  assert.match(config, /index index\.html;/);
  assert.match(config, /charset utf-8;/);
  assert.match(config, /location = \/\s*\{\s*try_files \/index\.html =404;/s);
  assert.match(config, /location ~ \^\/\(index\\\.html\|styles\\\.css\|app\\\.js\)\$\s*\{\s*try_files \$uri =404;/s);
  assert.match(config, /location \/\s*\{\s*return 404;\s*\}/s);
  assert.match(config, /location \/api\/\s*\{\s*alias \/srv\/share\/;[\s\S]*?index __autoindex_only__;\s*autoindex on;\s*autoindex_format json;[\s\S]*?limit_except GET HEAD\s*\{\s*deny all;/);
  assert.match(config, /location \/icons\/\s*\{\s*alias \/srv\/nginx-file-ui\/icons\/;[\s\S]*?add_header Cache-Control "no-cache" always;[\s\S]*?limit_except GET HEAD\s*\{\s*deny all;/s);
  assert.match(config, /Content-Security-Policy/);
  assert.match(config, /X-Content-Type-Options "nosniff"/);
  assert.match(config, /Referrer-Policy "no-referrer"/);
  assert.match(config, /X-Frame-Options "DENY"/);
  assert.match(config, /location \/api\/[\s\S]*disable_symlinks on/);
  assert.match(config, /location \/api\/[\s\S]*types\s*\{\s*\}/);
  assert.match(config, /location \/api\/[\s\S]*Content-Disposition "attachment"/);
  assert.equal(config.match(/^\s*location\b/gm)?.length, 5);
  assert.doesNotMatch(config, /autoindex_exact_size/);

  for (const directive of [
    "dav_methods", "proxy_pass", "ssl_certificate", "Access-Control-Allow-Origin",
    "auth_basic", "proxy_cache", "expires",
  ]) {
    assert.doesNotMatch(config, new RegExp(directive));
  }
});

test("schedules package icon generation", async () => {
  const service = await readFile(new URL("./deploy/nginx-file-ui-icons.service", import.meta.url), "utf8");
  const timer = await readFile(new URL("./deploy/nginx-file-ui-icons.timer", import.meta.url), "utf8");

  assert.match(service, /^\[Unit\]\nDescription=.*\n\n\[Service\]\nType=oneshot\nUser=nginx-file-ui-icons\nGroup=nginx-file-ui-icons\nNoNewPrivileges=yes\nProtectSystem=strict\nProtectHome=yes\nPrivateTmp=yes\nReadWritePaths=\/srv\/nginx-file-ui\/icons\n[\s\S]*ExecStart=\/srv\/nginx-file-ui\/scripts\/generate-icons-linux\.sh \/srv\/share \/srv\/nginx-file-ui\/icons\n?$/);
  assert.match(timer, /^\[Unit\]\nDescription=.*\n\n\[Timer\]\nOnBootSec=1min\nOnUnitActiveSec=1min\nAccuracySec=1s\nUnit=nginx-file-ui-icons\.service\n\n\[Install\]\nWantedBy=timers\.target\n?$/);
});

test("bounds icon generator resources and Windows logs", async () => {
  const service = await readFile(new URL("./deploy/nginx-file-ui-icons.service", import.meta.url), "utf8");
  const windows = await readFile(new URL("./scripts/generate-icons-windows.ps1", import.meta.url), "utf8");

  for (const directive of [
    "TimeoutStartSec=5min",
    "MemoryMax=512M",
    "CPUQuota=50%",
    "TasksMax=64",
    "TemporaryFileSystem=/tmp:rw,size=512M,mode=1777",
  ]) assert.ok(service.includes(directive), `contains ${directive}`);
  assert.match(windows, /\$MaxLogBytes\s*=\s*5MB/);
  assert.match(windows, /Move-Item[\s\S]*icon-generator\.log\.1/);
});

test("defines a secure Linux deployment contract", async () => {
  const scriptUrl = new URL("./deploy/deploy-linux.sh", import.meta.url);
  const run = (args) => execFile("bash", [scriptUrl.pathname, ...args]);

  await run(["--help"]);
  await assert.rejects(
    run(["--software-root", "/data/software"]),
    (error) => error.code === 2 && /--repository-url is required/.test(error.stderr),
  );
  await assert.rejects(
    run(["--repository-url", "https://example.test/repo.git"]),
    (error) => error.code === 2 && /--software-root is required/.test(error.stderr),
  );
  await assert.rejects(
    run([
      "--repository-url", "https://example.test/repo.git",
      "--software-root", "/",
    ]),
    (error) => error.code === 2 && /must not be \//.test(error.stderr),
  );

  const source = await readFile(scriptUrl, "utf8");
  for (const text of [
    "apt-get", "dnf", "yum", "nginx -t", "disable_symlinks on",
    "Content-Disposition", "X-Content-Type-Options", "Content-Security-Policy",
    "limit_except GET HEAD",
  ]) assert.ok(source.includes(text), `contains ${text}`);
  assert.doesNotMatch(source, /software_root=\/srv\/share/);
});

test("defines a secure Windows deployment contract", async () => {
  const source = await readFile(new URL("./deploy/deploy-windows.ps1", import.meta.url), "utf8");
  for (const text of [
    "[Parameter(Mandatory = $true)]",
    "[string]$RepositoryUrl",
    "[string]$SoftwareRoot",
    "https://nginx.org/download/nginx-1.31.3.zip",
    "934a8fedd91646a4d7c51079ac9b71397d1caf7a6aeb81ccfd361250c04ace2c",
    "Get-FileHash",
    "Content-Disposition",
    "X-Content-Type-Options",
    "Register-ScheduledTask",
    "ExecutionTimeLimit",
    "MultipleInstances",
  ]) assert.ok(source.includes(text), `contains ${text}`);
  assert.match(source, /Get-ChildItem[\s\S]*FileAttributes[\s\S]*ReparsePoint/);
  assert.match(source, /SoftwareRoot[\s\S]*StartsWith\('\\\\'\)/);
  assert.match(source, /status --porcelain/);
  assert.match(source, /conf\.d\/\*\.conf/);
  assert.match(source, /&\s*\$nginxExe[\s\S]*'-t'/);
  const managedMainConfig = source.match(/\$managedMainConfig\s*=\s*@'([\s\S]*?)'@/)?.[1] ?? "";
  assert.match(managedMainConfig, /include mime\.types;/);
  assert.match(managedMainConfig, /include conf\.d\/\*\.conf;/);
  assert.doesNotMatch(managedMainConfig, /include conf\/mime\.types;/);
  assert.doesNotMatch(managedMainConfig, /include conf\/conf\.d\/\*\.conf;/);
  assert.match(source, /\$legacyBrokenMainConfig/);
  assert.match(source, /\.Replace\("`r`n", "`n"\)\.Replace\("`r", "`n"\)/);
  assert.match(
    source,
    /\[String\]::Equals\(\$normalizedMainConfig,\s*\$normalizedLegacyConfig,\s*\[StringComparison\]::Ordinal\)/,
  );
  assert.match(source, /\(\?m\)\^\\s\*include\\s\+conf\\\.d/);
  assert.match(source, /\$previousMainConfig[\s\S]*Nginx configuration test[\s\S]*WriteAllText/);
  assert.doesNotMatch(source, /\[IO\.File\]::Replace\(\$temporary,\s*\$Destination,\s*\$null\)/);
  assert.match(
    source,
    /\$replacementBackup[\s\S]*\[IO\.File\]::Replace\(\$temporary,\s*\$Destination,\s*\$replacementBackup\)[\s\S]*Remove-Item -LiteralPath \$replacementBackup/,
  );
  assert.doesNotMatch(source, /SoftwareRoot\s*=\s*['"]C:\\share/);
  assert.doesNotMatch(source, /\/RU SYSTEM.*package icons/i);
});

test("defines a Git-free verified Windows offline bundle", async () => {
  const [builder, deployer, guide, readme, gitignore] = await Promise.all([
    readFile(new URL("./deploy/build-windows-bundle.ps1", import.meta.url), "utf8"),
    readFile(new URL("./deploy/deploy-windows.ps1", import.meta.url), "utf8"),
    readFile(new URL("./deploy/WINDOWS-OFFLINE-DEPLOYMENT.md", import.meta.url), "utf8"),
    readFile(new URL("./README.md", import.meta.url), "utf8"),
    readFile(new URL("./.gitignore", import.meta.url), "utf8"),
  ]);

  for (const path of [
    "manifest.json",
    "deploy-windows.ps1",
    "WINDOWS-OFFLINE-DEPLOYMENT.md",
    "app/index.html",
    "app/styles.css",
    "app/app.js",
    "app/generate-icons-windows.ps1",
    "packages/nginx-1.31.3.zip",
  ]) assert.ok(builder.includes(path), `builder includes ${path}`);
  assert.match(builder, /Get-FileHash[\s\S]*Compress-Archive[\s\S]*\.sha256/);
  assert.match(deployer, /\[string\]\$BundleRoot/);
  assert.match(deployer, /ConvertFrom-Json[\s\S]*formatVersion/);
  assert.match(deployer, /Git-free offline mode|offline mode/i);
  assert.match(deployer, /RepositoryUrl and BundleRoot are mutually exclusive/);
  assert.match(deployer, /Get-FileHash[\s\S]*embeddedNginxZip/);
  assert.match(guide, /-SoftwareRoot[\s\S]*manifest\.json[\s\S]*SHA-256/);
  assert.match(readme, /WINDOWS-OFFLINE-DEPLOYMENT\.md[\s\S]*GitHub Releases/);
  assert.match(gitignore, /^\/dist\/$/m);
});

test("generates incremental mirrored EXE and MSI icons", async (t) => {
  const root = await mkdtemp("/tmp/package-icons-");
  const source = `${root}/software`;
  const icons = `${root}/icons`;
  const bin = `${root}/bin`;
  const log = `${root}/tools.log`;
  const script = new URL("./scripts/generate-icons-linux.sh", import.meta.url);
  const run = (extraEnv = {}) => execFile(script.pathname, [source, icons], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOG: log, ...extraEnv },
  });
  const tool = async (name, body) => {
    const path = `${bin}/${name}`;
    await writeFile(path, `#!/usr/bin/env bash\nset -eu\n${body}`);
    await chmod(path, 0o755);
  };

  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(existsSync(script), true);
  await Promise.all([
    mkdir(`${source}/办公软件`, { recursive: true }),
    mkdir(bin, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(`${source}/办公软件/Chat Setup.EXE`, "exe"),
    writeFile(`${source}/办公软件/Product.MSI`, "msi"),
    writeFile(`${source}/办公软件/EmbeddedPe.MSI`, "msi"),
    writeFile(log, ""),
  ]);
  const v1 = new Date("2020-01-01T00:00:00Z");
  await Promise.all([
    utimes(`${source}/办公软件/Chat Setup.EXE`, v1, v1),
    utimes(`${source}/办公软件/Product.MSI`, v1, v1),
    utimes(`${source}/办公软件/EmbeddedPe.MSI`, v1, v1),
  ]);
  await tool("wrestool", `all="$*"
input="\${@: -1}"
printf 'wrestool:%s\\n' "$all" >> "$LOG"
out=""
while [ "$#" -gt 0 ]; do
  [ "$1" = "-o" ] && { out="$2"; shift 2; continue; }
  shift
done
case "$all" in
  *Broken.exe*) printf 'wrestool failure\n' >&2; exit 1;;
  *BadIcon.exe*) mkdir -p "$out"; printf badico > "$out/icon.ico"; exit 0;;
  *Stale.exe*) if grep -q broken "$input"; then printf 'wrestool failure\n' >&2; exit 1; fi;;
  *Race.exe*) printf changed >> "$input";;
esac
mkdir -p "$out"
printf '\\000\\000\\001\\000ico' > "$out/icon.ico"
`);
  await tool("icotool", `input="\${@: -1}"
printf 'icotool:%s\\n' "$input" >> "$LOG"
out=""
while [ "$#" -gt 0 ]; do
  [ "$1" = "-o" ] && { out="$2"; shift 2; continue; }
  shift
done
[ -d "$out" ] || exit 1
mkdir -p "$out"
if grep -q '^badico' "$input"; then
  printf 'icotool failure\n' >&2
  exit 1
fi
printf small > "$out/small.png"
printf 'LARGER-PNG:%s' "$input" > "$out/large.png"
`);
  await tool("msiinfo", `case "$1" in
  export) case "$2" in *Broken.msi) printf 'msiinfo failure\\n' >&2; exit 1;; esac
          case "$2" in *NoIcon.msi) printf 'Property\\tValue\\n';; *)
            printf 'Property\\tValue\\nARPPRODUCTICON\\tProductIcon.ico\\n';;
          esac;;
  extract) [ "$#" -eq 3 ] || exit 64
           [ "$3" = "Icon.ProductIcon.ico" ] || exit 65
           printf 'msiinfo:%s:%s\\n' "$2" "$3" >> "$LOG"
           case "$2" in
             *EmbeddedPe.MSI) printf 'MZpe';;
             *Unsupported.msi) printf 'not-an-icon';;
             *) printf '\\000\\000\\001\\000ico';;
           esac;;
esac
`);

  const initialRun = await run();
  assert.doesNotMatch(initialRun.stderr, /ignored null byte in input/);
  assert.equal(existsSync(`${icons}/办公软件/Chat Setup.EXE.png`), true);
  assert.match(await readFile(`${icons}/办公软件/Chat Setup.EXE.png`, "utf8"), /^LARGER-PNG:.*icon\.ico$/);
  assert.match(await readFile(`${icons}/办公软件/Product.MSI.png`, "utf8"), /^LARGER-PNG:.*stream$/);
  assert.match(await readFile(`${icons}/办公软件/EmbeddedPe.MSI.png`, "utf8"), /^LARGER-PNG:.*icon\.ico$/);
  assert.equal((await stat(`${icons}/办公软件/Chat Setup.EXE.png`)).mode & 0o777, 0o644);
  assert.equal(
    Math.trunc((await stat(`${icons}/办公软件/Chat Setup.EXE.png`)).mtimeMs / 1000),
    Math.trunc((await stat(`${source}/办公软件/Chat Setup.EXE`)).mtimeMs / 1000),
  );
  assert.equal(existsSync(`${icons}/Broken.exe.png`), false);
  const firstLog = await readFile(log, "utf8");
  assert.match(firstLog, /wrestool:.*Chat Setup\.EXE/);
  assert.match(firstLog, /msiinfo:.*Product\.MSI:Icon\.ProductIcon\.ico/);
  assert.match(firstLog, /msiinfo:.*EmbeddedPe\.MSI:Icon\.ProductIcon\.ico/);

  await run();
  assert.equal(await readFile(log, "utf8"), firstLog);

  const v2 = new Date("2021-01-01T00:00:00Z");
  await utimes(`${source}/办公软件/Chat Setup.EXE`, v2, v2);
  await run();
  const finalLog = await readFile(log, "utf8");
  assert.equal((finalLog.match(/wrestool:.*Chat Setup\.EXE/g) ?? []).length, 2);
  assert.equal((finalLog.match(/msiinfo:.*Product\.MSI/g) ?? []).length, 1);

  await Promise.all([
    writeFile(`${source}/Broken.exe`, "broken"),
    writeFile(`${source}/Broken.msi`, "broken"),
    writeFile(`${source}/BadIcon.exe`, "bad icon"),
    writeFile(`${source}/Recovery.exe`, "recovery"),
    writeFile(`${source}/Stale.exe`, "working"),
    writeFile(`${source}/Race.exe`, "racing"),
    writeFile(`${source}/Unsupported.msi`, "unsupported"),
    writeFile(`${source}/NoIcon.msi`, "no icon"),
    writeFile(`${icons}/Race.exe.png`, "stale"),
    writeFile(`${icons}/Unsupported.msi.png`, "stale"),
  ]);
  await Promise.all([
    utimes(`${icons}/Race.exe.png`, v1, v1),
    utimes(`${icons}/Unsupported.msi.png`, v1, v1),
  ]);
  const recoveryRun = await run();
  assert.match(recoveryRun.stderr, /Broken\.exe/);
  assert.match(recoveryRun.stderr, /wrestool failure/);
  assert.match(recoveryRun.stderr, /Broken\.msi/);
  assert.match(recoveryRun.stderr, /msiinfo failure/);
  assert.match(recoveryRun.stderr, /BadIcon\.exe/);
  assert.match(recoveryRun.stderr, /icotool failure/);
  assert.equal(existsSync(`${icons}/Broken.exe.png`), false);
  assert.equal(existsSync(`${icons}/Broken.msi.png`), false);
  assert.equal(existsSync(`${icons}/BadIcon.exe.png`), false);
  assert.equal(existsSync(`${icons}/Recovery.exe.png`), true, recoveryRun.stderr);
  assert.equal(existsSync(`${icons}/Stale.exe.png`), true, recoveryRun.stderr);
  assert.equal(existsSync(`${icons}/Race.exe.png`), false);
  assert.equal(existsSync(`${icons}/Unsupported.msi.png`), false);
  assert.equal(existsSync(`${icons}/NoIcon.msi.png`), false);

  await writeFile(`${source}/Stale.exe`, "broken");
  await utimes(`${source}/Stale.exe`, new Date(), new Date(Date.now() + 2_000));
  const staleRun = await run();
  assert.match(staleRun.stderr, /Stale\.exe/);
  assert.equal(existsSync(`${icons}/Stale.exe.png`), false);

  await Promise.all([
    mkdir(`${source}/infra-fail`, { recursive: true }),
    mkdir(`${source}/infra-ok`, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(`${source}/infra-fail/CopyFail.exe`, "copy failure"),
    writeFile(`${source}/infra-ok/Continues.exe`, "healthy"),
  ]);
  await tool("cp", `destination="\${@: -1}"
case "$destination" in
  */infra-fail/*) printf 'cp failure\\n' >&2; exit 73;;
esac
exec /bin/cp "$@"
`);
  await assert.rejects(run(), (error) => error.code !== 0 && /CopyFail\.exe/.test(error.stderr));
  assert.equal(existsSync(`${icons}/infra-fail/CopyFail.exe.png`), false);
  assert.equal(existsSync(`${icons}/infra-ok/Continues.exe.png`), true);
  await rm(`${bin}/cp`);

  const signalSource = `${root}/signal-source`;
  const signalIcons = `${root}/signal-icons`;
  const workLog = `${root}/work.log`;
  await mkdir(signalSource, { recursive: true });
  await writeFile(`${signalSource}/Interrupted.exe`, "interrupted");
  await tool("wrestool", `out=""
while [ "$#" -gt 0 ]; do
  [ "$1" = "-o" ] && { out="$2"; shift 2; continue; }
  shift
done
printf %s "$out" > "$WORK_LOG"
kill -TERM "$PPID"
`);
  await assert.rejects(
    execFile(script.pathname, [signalSource, signalIcons], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOG: log, WORK_LOG: workLog },
    }),
    (error) => error.code === 143,
  );
  assert.equal(existsSync(await readFile(workLog, "utf8")), false);

  await tool("find", `if [ "$1" = "$FAIL_FIND_ROOT" ]; then
  printf 'find failure\\n' >&2
  exit 74
fi
exec /usr/bin/find "$@"
`);
  await assert.rejects(run({ FAIL_FIND_ROOT: source }), (error) => error.code === 74);
});

test("defines the Windows icon generator contract (static only)", async () => {
  // Linux CI validates the script contract; it does not claim Windows runtime coverage.
  const script = await readFile(
    new URL("./scripts/generate-icons-windows.ps1", import.meta.url),
    "utf8",
  );

  assert.match(script, /^#requires\s+-Version\s+5\.1\s*$/m);
  assert.match(script, /param\s*\([\s\S]*Mandatory\s*=\s*\$true[\s\S]*\[string\]\s*\$SoftwareRoot[\s\S]*Mandatory\s*=\s*\$true[\s\S]*\[string\]\s*\$IconRoot/i);
  assert.match(script, /\$sourceRoot\s*=\s*\(Resolve-Path\s+-LiteralPath\s+\$SoftwareRoot\)\.ProviderPath/);
  assert.match(script, /New-Item\s+-ItemType\s+Directory\s+-Path\s+\$IconRoot\s+-Force/);
  assert.match(script, /\$iconRoot\s*=\s*\(Resolve-Path\s+-LiteralPath\s+\$IconRoot\)\.ProviderPath/);
  assert.match(script, /Get-ChildItem\s+-LiteralPath\s+\$sourceRoot\s+-File\s+-Recurse/);
  assert.match(script, /Where-Object\s*\{\s*\$_\.Extension\s+-ieq\s+['"]\.exe['"]\s+-or\s+\$_\.Extension\s+-ieq\s+['"]\.msi['"]\s*\}/);
  assert.match(script, /System\.Drawing/);
  assert.match(script, /ExtractAssociatedIcon\s*\(\s*\$package\.FullName\s*\)/);
  assert.match(script, /WindowsInstaller\.Installer/);
  assert.match(script, /OpenDatabase\s*\(\s*\$package\.FullName\s*,\s*0\s*\)/);
  assert.match(script, /ARPPRODUCTICON/);
  assert.match(script, /FROM\s+``Icon``/i);
  assert.match(script, /SELECT\s+``Data``\s+FROM\s+``Icon``\s+WHERE\s+``Name``\s*=\s*\?/i);
  assert.match(script, /\$iconParameters\s*=\s*\$installer\.CreateRecord\(\s*1\s*\)/);
  assert.match(script, /\$iconParameters\.StringData\(\s*1\s*\)\s*=\s*\$iconName/);
  assert.match(script, /\$iconView\.Execute\(\s*\$iconParameters\s*\)/);
  assert.match(script, /@\([\s\S]*?\$iconParameters[\s\S]*?\$database[\s\S]*?\$installer[\s\S]*?\)/);
  assert.doesNotMatch(script, /\.Replace\(\s*["']'["']\s*,\s*["']''["']\s*\)/);
  assert.match(script, /ReadStream\s*\(\s*1\s*,\s*\$iconRecord\.DataSize\s*\(\s*1\s*\)\s*,\s*1\s*\)/);
  assert.match(script, /\$bytes\s*=\s*\[Array\]::CreateInstance\(\s*\[byte\]\s*,\s*\$stream\.Length\s*\)/);
  assert.match(script, /\$bytes\[\$i\]\s*=\s*\[byte\]\[char\]\$stream\[\$i\]/);
  assert.match(script, /\$bytes\.Length\s+-ge\s+4[\s\S]*?\$bytes\[0\]\s+-eq\s+0x00[\s\S]*?\$bytes\[1\]\s+-eq\s+0x00[\s\S]*?\$bytes\[2\]\s+-eq\s+0x01[\s\S]*?\$bytes\[3\]\s+-eq\s+0x00/);
  assert.match(script, /\$tempStreamFile\s*=\s*Join-Path\s+\$targetDir\s+[^\r\n]*\.ico[\s\S]*?\[IO\.File\]::WriteAllBytes\(\s*\$tempStreamFile\s*,\s*\$bytes\s*\)[\s\S]*?\[System\.Drawing\.Icon\]::new\(\s*\$tempStreamFile\s*\)/);
  assert.match(script, /elseif\s*\([\s\S]*?\$bytes\.Length\s+-ge\s+2[\s\S]*?\$bytes\[0\]\s+-eq\s+0x4D[\s\S]*?\$bytes\[1\]\s+-eq\s+0x5A/);
  assert.match(script, /\$tempStreamFile\s*=\s*Join-Path\s+\$targetDir\s+[^\r\n]*\.exe[\s\S]*?\[IO\.File\]::WriteAllBytes\(\s*\$tempStreamFile\s*,\s*\$bytes\s*\)[\s\S]*?ExtractAssociatedIcon\(\s*\$tempStreamFile\s*\)/);
  assert.match(script, /throw\s+['"]Unsupported MSI Icon\.Data stream/);
  assert.match(script, /\$bitmap\s*=\s*\$icon\.ToBitmap\(\)/);
  assert.match(script, /\$bitmap\.Save\(\s*\$tempPng\s*,\s*\[System\.Drawing\.Imaging\.ImageFormat\]::Png\s*\)/);
  assert.match(script, /\$sourceLength\s*=\s*\$sourceState\.Length/);
  assert.match(script, /\$sourceLastWriteTimeUtc\s*=\s*\$sourceState\.LastWriteTimeUtc/);
  assert.match(script, /LastWriteTimeUtc\s*-ge\s*\$sourceLastWriteTimeUtc/);
  assert.match(script, /\[IO\.File\]::SetLastWriteTimeUtc\(\s*\$tempPng\s*,\s*\$sourceLastWriteTimeUtc\s*\)/);
  assert.match(script, /\$currentSource\s*=\s*Get-Item\s+-LiteralPath\s+\$package\.FullName[\s\S]*?\$currentSource\.Length\s+-ne\s+\$sourceLength[\s\S]*?\$currentSource\.LastWriteTimeUtc\s+-ne\s+\$sourceLastWriteTimeUtc[\s\S]*?throw\s+['"]Source changed during icon extraction/);
  assert.match(script, /Substring\s*\(\s*\$sourceRoot\.Length\s*\)/);
  assert.match(script, /\$relative\s*\+\s*['"]\.png['"]/);
  assert.match(script, /\$tempPng\s*=\s*Join-Path\s+\$targetDir\s+[^\r\n]*\.png/);
  assert.match(script, /@\(\s*\$tempPng\s*,\s*\$tempStreamFile\s*\)/);
  assert.match(script, /foreach[\s\S]*?try\s*\{[\s\S]*?catch\s*\{/i);
  assert.match(script, /foreach\s*\(\s*\$package\s+in\s+\$packages\s*\)\s*\{[\s\S]*?try\s*\{\s*\$relative\s*=/i);
  assert.match(script, /Write-Error[\s\S]*?\$package\.FullName[\s\S]*?\$_\.Exception/);
  assert.match(script, /\[IO\.File\]::Exists\(\s*\$target\s*\)[\s\S]*?\[IO\.File\]::Replace\(\s*\$tempPng\s*,\s*\$target\s*,\s*\$null\s*\)[\s\S]*?else\s*\{[\s\S]*?\[IO\.File\]::Move\(\s*\$tempPng\s*,\s*\$target\s*\)/);
  assert.doesNotMatch(script, /\bMove-Item\b[^\r\n]*(?:\$tempPng|\$target)/i);
  assert.match(script, /finally\s*\{[\s\S]*?\.Dispose\s*\([\s\S]*?\.Close\s*\([\s\S]*?FinalReleaseComObject[\s\S]*?Remove-Item/i);
  assert.doesNotMatch(script, /\b(?:msiexec|InstallProduct)\b/i);
  assert.match(script, /\$logPath\s*=\s*Join-Path\s+\$env:ProgramData\s+['"]nginx-file-ui\\icon-generator\.log['"]/);
  assert.match(script, /New-Item\s+-ItemType\s+Directory\s+-Path\s+\$logDir\s+-Force/);
  assert.match(script, /Add-Content\s+-LiteralPath\s+\$logPath\s+-Value\s+\$message/);
  assert.match(script, /Get-ChildItem[\s\S]*?-ErrorAction\s+SilentlyContinue[\s\S]*?-ErrorVariable\s+\+?enumerationErrors/);
  assert.match(script, /foreach\s*\(\s*\$enumerationError\s+in\s+\$enumerationErrors\s*\)[\s\S]*?Report-Failure/);
  assert.match(script, /\$hadFailure\s*=\s*\$true/);
  assert.match(script, /catch\s*\{\s*\$packageError\s*=\s*\$_[\s\S]*?\$refreshNeeded[\s\S]*?Remove-Item\s+-LiteralPath\s+\$target\s+-Force[\s\S]*?Report-Failure[\s\S]*?\$packageError\.Exception\.Message/);
  assert.match(script, /if\s*\(\s*\$hadFailure\s*\)\s*\{\s*exit\s+1\s*\}/);
});

test("defines the software center visual contract", async () => {
  const [html, styles] = await Promise.all([
    readFile(new URL("./index.html", import.meta.url), "utf8"),
    readFile(new URL("./styles.css", import.meta.url), "utf8"),
  ]);

  assert.match(styles, /--accent:\s*#0f62d6;/);
  assert.match(styles, /\.app-shell\s*\{[^}]*grid-template-columns:\s*220px\s+minmax\(0,\s*1fr\)/s);
  assert.match(styles, /\.hero\s*\{[^}]*linear-gradient\(/s);
  for (const breakpoint of [980, 720, 460]) {
    assert.match(styles, new RegExp(`@media\\s*\\(max-width:\\s*${breakpoint}px\\)`));
  }
  assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(styles, /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\.sidebar\s*\{\s*display:\s*none/s);
  assert.match(html, /<nav class="mobile-nav" aria-label="移动主导航">[\s\S]*?data-view="home" href="\/\?path=\/"[\s\S]*?data-view="apps"[\s\S]*?data-view="categories"/);
  assert.match(styles, /\.mobile-nav\s*\{[^}]*display:\s*none/);
  assert.match(styles, /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\.mobile-nav\s*\{[^}]*display:\s*flex/s);
  assert.match(styles, /\.search-box:focus-within\s*\{[^}]*outline:\s*3px\s+solid\s+var\(--accent\)/s);
  assert.match(styles, /:focus-visible\s*\{/);
});

test("uses a transparent background only for visible package images", async () => {
  const styles = await readFile(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(styles, /\.app-icon:has\(>\s*img:not\(\[hidden\]\)\)\s*\{[^}]*background:\s*transparent/im);
  assert.match(styles, /\.app-icon\s*\{[^}]*background:\s*linear-gradient/im);
});
