const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const kinds = {
  exe: "应用安装包", msi: "应用安装包", msix: "应用安装包", appx: "应用安装包", apk: "应用安装包",
  dmg: "磁盘映像", iso: "磁盘映像",
  zip: "压缩文件", "7z": "压缩文件", rar: "压缩文件", tar: "压缩文件", gz: "压缩文件",
  deb: "软件包", rpm: "软件包",
};
const layoutStorageKey = "nginx-file-ui-layout";

export function readLayoutPreference(storage) {
  try {
    return (storage ?? globalThis.localStorage)?.getItem(layoutStorageKey) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function saveLayoutPreference(layout, storage) {
  try {
    (storage ?? globalThis.localStorage)?.setItem(layoutStorageKey, layout);
  } catch {
    // Storage can be disabled; the current-page selection still works.
  }
}

export function normalizePath(path) {
  const segments = String(path).split("/").filter((segment) => segment && segment !== ".");
  if (segments.includes("..")) throw new Error("parent path is not allowed");
  return segments.length ? `/${segments.join("/")}/` : "/";
}

export function apiUrl(path) {
  const segments = normalizePath(path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return segments ? `/api/${segments}/` : "/api/";
}

export function iconUrl(path, name, mtime = "") {
  const segments = normalizePath(path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return `/icons/${segments ? `${segments}/` : ""}${encodeURIComponent(name)}.png${mtime ? `?v=${encodeURIComponent(mtime)}` : ""}`;
}

export function parentPath(path) {
  const segments = normalizePath(path).split("/").filter(Boolean);
  return segments.length > 1 ? `/${segments.slice(0, -1).join("/")}/` : "/";
}

export function sortEntries(entries) {
  return [...entries].sort((a, b) => (b.type === "directory") - (a.type === "directory") || collator.compare(a.name, b.name));
}

export function filterEntries(entries, query) {
  const needle = query.trim().toLocaleLowerCase();
  return needle ? entries.filter(({ name }) => name.toLocaleLowerCase().includes(needle)) : entries;
}

export function entryLocation(entry) {
  const segments = normalizePath(entry.path ?? "/").split("/").filter(Boolean);
  return segments.join(" / ") || "首页";
}

export function entriesForView(entries, view) {
  if (view === "apps") return entries.filter(({ type }) => type !== "directory");
  if (view === "categories") return entries.filter(({ type }) => type === "directory");
  return entries;
}

export function fileInfo(name) {
  const dot = name.lastIndexOf(".");
  const hasExtension = dot > 0 && dot < name.length - 1;
  const title = hasExtension ? name.slice(0, dot) : name;
  const extension = hasExtension ? name.slice(dot + 1).toUpperCase() : "FILE";
  const words = title.match(/[\p{L}\p{N}]+/gu) ?? [];
  const rawBadge = words.length > 1 ? words.slice(0, 2).map((word) => Array.from(word)[0]).join("") : Array.from(words[0] ?? "").slice(0, 2).join("");
  const badge = Array.from(rawBadge.toUpperCase()).slice(0, 2).join("") || "?";
  return { title, badge, kind: kinds[extension.toLowerCase()] ?? "文件", extension };
}

export function formatSize(size) {
  if (!size) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  return `${Number((size / 1024 ** index).toFixed(2))} ${units[index]}`;
}

export function parseListing(value) {
  if (!Array.isArray(value)) throw new Error("directory response must be a JSON array");
  if (value.some((entry) => !entry || typeof entry !== "object" || typeof entry.name !== "string" || typeof entry.type !== "string")) {
    throw new Error("directory response contains an invalid entry");
  }
  return value;
}

export function breadcrumbItems(path) {
  const items = [{ label: "首页", path: "/" }];
  const segments = normalizePath(path).split("/").filter(Boolean);
  segments.forEach((label, index) => items.push({ label, path: `/${segments.slice(0, index + 1).join("/")}/` }));
  return items;
}

export function statusCopy(status) {
  if (status === 403) return "没有权限访问此目录。";
  if (status === 404) return "此目录不存在。";
  return status ? `目录请求失败（${status}）。` : "无法连接到目录服务。";
}

export class SearchLimitError extends Error {
  constructor(limit) {
    super(`search index exceeded ${limit} limit`);
    this.name = "SearchLimitError";
  }
}

const searchLimits = { maxDepth: 24, maxDirectories: 2000, maxEntries: 50000 };

export async function buildSearchIndex(fetchDirectory, options = {}) {
  const limits = { ...searchLimits, ...options };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer`);
  }

  const queue = [{ path: "/", depth: 0 }];
  const visited = new Set();
  const index = [];

  while (queue.length) {
    const { path: queuedPath, depth } = queue.shift();
    if (depth > limits.maxDepth) throw new SearchLimitError("depth");
    const path = normalizePath(queuedPath);
    if (visited.has(path)) continue;
    if (visited.size >= limits.maxDirectories) throw new SearchLimitError("directories");
    visited.add(path);

    const entries = parseListing(await fetchDirectory(path));
    for (const entry of entries) {
      if (index.length >= limits.maxEntries) throw new SearchLimitError("entries");
      index.push({ ...entry, path });
      if (entry.type === "directory") {
        queue.push({ path: normalizePath(`${path}${entry.name}/`), depth: depth + 1 });
      }
    }
  }

  return index;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function joinPath(path, name) {
  return normalizePath(`${normalizePath(path)}${name}/`);
}

function fileUrl(path, name) {
  return `${apiUrl(path)}${encodeURIComponent(name)}`;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" }).format(date);
}

function modifiedClick(event) {
  return event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

export function startApp() {
  const search = document.getElementById("search");
  const breadcrumbs = document.getElementById("breadcrumbs");
  const hero = document.getElementById("hero");
  const status = document.getElementById("status");
  const categorySection = document.getElementById("category-section");
  const categories = document.getElementById("categories");
  const categoryCount = document.getElementById("category-count");
  const appSection = document.getElementById("app-section");
  const apps = document.getElementById("apps");
  const appCount = document.getElementById("app-count");
  const layoutButtons = document.querySelectorAll("[data-layout]");
  const resultContext = document.getElementById("result-context");
  const skeletonTemplate = document.getElementById("skeleton-template");
  const content = document.getElementById("content");
  const navItems = document.querySelectorAll("[data-view]");
  const state = { path: "/", entries: [], view: "home", layout: readLayoutPreference() };
  let activeRequest;
  let searchIndexPromise;
  let searchGeneration = 0;

  function currentPath() {
    return normalizePath(new URLSearchParams(location.search).get("path") ?? "/");
  }

  function currentView() {
    const view = new URLSearchParams(location.search).get("view");
    return view === "apps" || view === "categories" ? view : "home";
  }

  function getSearchIndex() {
    if (!searchIndexPromise) {
      const index = buildSearchIndex((path) => requestListing(path));
      searchIndexPromise = index;
      index.catch(() => {
        if (searchIndexPromise === index) searchIndexPromise = undefined;
      });
    }
    return searchIndexPromise;
  }

  function setStatus(message = "", { loading = false, label, run } = {}) {
    status.replaceChildren();
    if (loading) {
      status.append(document.createTextNode("正在加载目录…"), skeletonTemplate.content.cloneNode(true));
      return;
    }
    if (!message) return;
    status.append(document.createTextNode(message));
    if (label && run) {
      const button = element("button", "", label);
      button.type = "button";
      button.addEventListener("click", run);
      status.append(button);
    }
  }

  function syncView() {
    navItems.forEach((item) => {
      const view = item.getAttribute("data-view");
      const active = view === state.view && (view !== "home" || state.path === "/");
      item.classList.toggle("is-active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });
  }

  function syncLayout() {
    apps.classList.toggle("is-list-view", state.layout === "list");
    layoutButtons.forEach((button) => {
      const active = button.getAttribute("data-layout") === state.layout;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function navigate(path, view = "home") {
    state.view = view;
    syncView();
    const url = new URL(location.href);
    url.searchParams.set("path", normalizePath(path));
    if (view === "home") url.searchParams.delete("view");
    else url.searchParams.set("view", view);
    history.pushState({}, "", url);
    return load();
  }

  function renderBreadcrumbs() {
    breadcrumbs.replaceChildren();
    if (state.view !== "home") return;
    breadcrumbItems(state.path).forEach((item, index) => {
      if (index) breadcrumbs.append(element("span", "", " / "));
      if (item.path === state.path) {
        const current = element("span", "", item.label);
        current.setAttribute("aria-current", "page");
        breadcrumbs.append(current);
        return;
      }
      const link = element("a", "", item.label);
      const url = new URL(location.href);
      url.searchParams.set("path", item.path);
      url.searchParams.delete("view");
      link.href = url;
      link.addEventListener("click", (event) => {
        if (modifiedClick(event)) return;
        event.preventDefault();
        navigate(item.path);
      });
      breadcrumbs.append(link);
    });
  }

  function directoryCard(entry) {
    const path = joinPath(entry.path ?? state.path, entry.name);
    const card = element("a", "category-card");
    const url = new URL(location.href);
    url.searchParams.set("path", path);
    url.searchParams.delete("view");
    card.href = url;
    card.addEventListener("click", (event) => {
      if (modifiedClick(event)) return;
      event.preventDefault();
      navigate(path);
    });

    const icon = element("span", "folder-icon", "📁");
    icon.setAttribute("aria-hidden", "true");
    const copy = element("div", "card-copy");
    copy.append(element("p", "card-title", entry.name), element("p", "card-subtitle", "浏览此分类"));
    if (entry.path !== undefined) copy.append(element("p", "card-location", entryLocation(entry)));
    card.append(icon, copy);
    return card;
  }

  function fileCard(entry) {
    const info = fileInfo(entry.name);
    const path = entry.path ?? state.path;
    const card = element("a", "app-card");
    card.href = fileUrl(path, entry.name);
    card.download = entry.name;

    const icon = element("span", "app-icon");
    icon.setAttribute("aria-hidden", "true");
    const badge = element("span", "app-badge", info.badge);
    if (info.extension === "EXE" || info.extension === "MSI") {
      const image = element("img");
      image.setAttribute("alt", "");
      image.src = iconUrl(path, entry.name, entry.mtime);
      badge.hidden = true;
      image.addEventListener("error", () => {
        image.hidden = true;
        badge.hidden = false;
      });
      icon.append(image);
    }
    icon.append(badge);
    const meta = element("p", "card-meta");
    meta.append(
      element("span", "", `${info.extension} · ${formatSize(entry.size)}`),
      element("span", "", formatDate(entry.mtime)),
    );
    card.append(
      icon,
      element("p", "card-title", info.title),
      element("p", "card-subtitle", info.kind),
      meta,
    );
    if (entry.path !== undefined) card.append(element("p", "card-location", entryLocation(entry)));
    return card;
  }

  function render(query = "", source = state.entries, view = state.view) {
    const entries = sortEntries(filterEntries(entriesForView(source, view), query));
    const directories = entries.filter(({ type }) => type === "directory");
    const files = entries.filter(({ type }) => type !== "directory");

    categories.replaceChildren(...directories.map(directoryCard));
    apps.replaceChildren(...files.map(fileCard));
    categorySection.hidden = directories.length === 0;
    appSection.hidden = files.length === 0;
    categoryCount.textContent = `${directories.length} 个分类`;
    appCount.textContent = `${files.length} 个文件`;
    resultContext.textContent = query.trim()
      ? `“${query}”的搜索结果`
      : state.view === "apps" ? "全部软件"
        : state.view === "categories" ? "全部分类"
          : "";
    setStatus();

    if (!entries.length) {
      if (query.trim()) {
        setStatus(`没有找到与“${query}”匹配的内容。`, {
          label: "清除搜索",
          run: () => {
            search.value = "";
            render();
            search.focus();
          },
        });
      } else {
        setStatus("此分类暂时没有内容。");
      }
    }
  }

  async function requestListing(path, signal) {
    let response;
    try {
      response = await fetch(apiUrl(path), {
        headers: { Accept: "application/json" },
        signal,
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new Error(statusCopy());
    }
    if (!response.ok) {
      const error = new Error(statusCopy(response.status));
      error.status = response.status;
      throw error;
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new Error("目录接口没有返回有效的 JSON。");
    }
    return parseListing(payload);
  }

  async function searchAll(query) {
    const generation = ++searchGeneration;
    if (!query.trim()) {
      render();
      return;
    }

    categorySection.hidden = true;
    appSection.hidden = true;
    setStatus("正在搜索整个软件库…");
    try {
      const index = await getSearchIndex();
      if (generation !== searchGeneration || search.value !== query) return;
      render(query, index, "home");
    } catch (error) {
      searchIndexPromise = undefined;
      if (generation !== searchGeneration) return;
      setStatus(error.name === "SearchLimitError"
        ? "软件库规模超过搜索上限，请按分类浏览。"
        : error.message || statusCopy(), {
        label: "重试",
        run: () => searchAll(search.value),
      });
    }
  }

  async function load() {
    const restoreSearchFocus = document.activeElement === search;
    let ready = false;
    searchGeneration += 1;
    search.disabled = true;
    state.entries = [];
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    categorySection.hidden = true;
    appSection.hidden = true;
    hero.hidden = true;
    search.value = "";
    setStatus("", { loading: true });

    try {
      const path = currentPath();
      state.view = currentView();
      state.path = state.view === "home" ? path : "/";
      if (state.path !== path) {
        const url = new URL(location.href);
        url.searchParams.set("path", state.path);
        history.replaceState({}, "", url);
      }
      syncView();
      const listing = state.view === "apps"
        ? await getSearchIndex()
        : await requestListing(state.path, request.signal);
      if (activeRequest !== request) return;
      state.entries = listing;
      hero.hidden = state.path !== "/" || state.view !== "home";
      renderBreadcrumbs();
      render(search.value);
      if (!restoreSearchFocus && document.activeElement !== search) content.focus({ preventScroll: true });
      ready = true;
    } catch (error) {
      if (error.name === "AbortError") return;
      if (activeRequest !== request) return;
      state.entries = [];
      hero.hidden = state.path !== "/" || state.view !== "home";
      renderBreadcrumbs();
      setStatus(error.message || statusCopy(), {
        label: error.status === 404 ? "返回首页" : "重试",
        run: error.status === 404 ? () => navigate("/") : load,
      });
    } finally {
      if (activeRequest === request && ready) {
        search.disabled = false;
        if (restoreSearchFocus) search.focus();
      }
    }
  }

  search.addEventListener("input", () => {
    if (!search.disabled) return searchAll(search.value);
  });
  navItems.forEach((item) => item.addEventListener("click", (event) => {
    if (modifiedClick(event)) return;
    event.preventDefault();
    return navigate("/", item.getAttribute("data-view"));
  }));
  layoutButtons.forEach((button) => button.addEventListener("click", () => {
    const layout = button.getAttribute("data-layout");
    if (layout !== "grid" && layout !== "list") return;
    state.layout = layout;
    syncLayout();
    saveLayoutPreference(layout);
  }));
  addEventListener("popstate", load);
  syncView();
  syncLayout();
  load();
}

if (typeof document !== "undefined") startApp();
