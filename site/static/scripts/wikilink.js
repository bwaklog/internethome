const WIKILINK_PATTERN = /\[\[([^|\]]+?)(?:\|([^\]]*?))?\]\]/g;
const SKIPPED_ELEMENTS = "a, code, pre, script, style, textarea";

function normalizePath(path) {
    return decodeURIComponent(path)
        .replace(/^\/+/, "")
        .replace(/\.md$/, "")
        .replace(/\.html$/, "");
}

function pageName(path) {
    return path.slice(path.lastIndexOf("/") + 1).replace(/\.html$/, "");
}

function makeCandidates(index) {
    return Object.entries(index).map(([path, page]) => ({
        path,
        normalizedPath: normalizePath(path),
        name: pageName(path),
        title: page?.Frontmatter?.Title || "",
    }));
}

function resolveLink(target, pages, basePath = location.pathname) {
    const normalizedTarget = normalizePath(target.trim());
    if (!normalizedTarget) {
        return null;
    }

    const exact = pages.find((page) => page.normalizedPath === normalizedTarget);
    if (exact) {
        return exact.path;
    }

    const currentPath = normalizePath(basePath);
    const currentDirectory = currentPath.includes("/")
        ? currentPath.slice(0, currentPath.lastIndexOf("/") + 1)
        : "";
    const relative = pages.find(
        (page) => page.normalizedPath === currentDirectory + normalizedTarget,
    );
    if (relative) {
        return relative.path;
    }

    const matchingNames = pages.filter(
        (page) =>
            page.name === normalizedTarget ||
            page.title.toLowerCase() === normalizedTarget.toLowerCase(),
    );
    return matchingNames.length === 1 ? matchingNames[0].path : null;
}

function replaceWikilinks(root, pages, basePath) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;

    while ((node = walker.nextNode())) {
        if (
            !node.parentElement ||
            !node.parentElement.closest(SKIPPED_ELEMENTS)
        ) {
            textNodes.push(node);
        }
    }

    for (const textNode of textNodes) {
        if (!WIKILINK_PATTERN.test(textNode.nodeValue)) {
            WIKILINK_PATTERN.lastIndex = 0;
            continue;
        }

        WIKILINK_PATTERN.lastIndex = 0;
        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        let match;

        while ((match = WIKILINK_PATTERN.exec(textNode.nodeValue))) {
            fragment.append(textNode.nodeValue.slice(lastIndex, match.index));
            const destination = resolveLink(match[1], pages, basePath);

            if (!destination) {
                fragment.append(match[0]);
            } else {
                const link = document.createElement("a");
                link.href = `/${destination}`;
                link.textContent = match[2] || match[1].trim();
                link.classList.add("wikilink");
                fragment.append(link);
            }
            lastIndex = WIKILINK_PATTERN.lastIndex;
        }

        fragment.append(textNode.nodeValue.slice(lastIndex));
        textNode.replaceWith(fragment);
    }
}

let pagesPromise;

function loadPages() {
    if (!pagesPromise) {
        pagesPromise = fetch("/static/index.json").then((response) => {
            if (!response.ok) {
                throw new Error(`Unable to load wikilink index (${response.status})`);
            }
            return response.json().then(makeCandidates);
        });
    }
    return pagesPromise;
}

window.initializeWikilinks = async function (root, baseUrl = location.href) {
    const pages = await loadPages();
    const basePath = new URL(baseUrl, location.href).pathname;
    replaceWikilinks(root, pages, basePath);
};

async function initialize() {
    try {
        await window.initializeWikilinks(document.body);
    } catch (error) {
        console.error("Wikilinks could not be initialized:", error);
    }
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
} else {
    initialize();
}