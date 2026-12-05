const previewCache = new Map();
const previewDelay = 250;
const previewStack = [];
let pendingLink = null;
let openTimer;
let pointerTarget = null;

function getSameSiteUrl(link) {
    try {
        const url = new URL(link.href, window.location.href);
        return url.origin === window.location.origin ? url : null;
    } catch (error) {
        return null;
    }
}

function getFootnotePreview(link) {
    const hash = link.hash;
    if (!hash.startsWith("#fn:")) {
        return null;
    }

    const id = decodeURIComponent(hash.slice(1));
    const previewContent = link.closest(".wikilink-preview-content");
    const footnote = previewContent
        ? Array.from(previewContent.querySelectorAll("[id]")).find(
            (element) => element.id === id,
        )
        : document.getElementById(id);
    if (!footnote) {
        throw new Error(`Footnote target not found: ${hash}`);
    }

    const content = document.createElement("div");
    content.className = "wikilink-preview-content";
    for (const child of footnote.childNodes) {
        content.append(child.cloneNode(true));
    }
    content.querySelectorAll(".footnote-backref").forEach((backlink) => {
        backlink.remove();
    });

    return { content };
}

function extractPageContent(content, pageUrl) {
    const body = document.createElement("div");
    body.className = "wikilink-preview-content";
    if (!content) {
        return body;
    }

    const pageTitle = content.querySelector(".post-title, h1");
    const pageDate = content.querySelector(".post-list-date");
    let bodyStarted = !pageTitle && !pageDate;

    for (const child of content.childNodes) {
        if (child === pageTitle || child === pageDate) {
            bodyStarted = true;
            continue;
        }
        if (
            child.nodeType === Node.ELEMENT_NODE &&
            child.matches("header, .post-author, footer")
        ) {
            if (bodyStarted && child.matches(".post-author, footer")) {
                break;
            }
            continue;
        }
        if (!bodyStarted) {
            continue;
        }
        body.append(child.cloneNode(true));
    }

    body.querySelectorAll("a[href], img[src]").forEach((element) => {
        const attribute = element.hasAttribute("href") ? "href" : "src";
        const value = element.getAttribute(attribute);
        try {
            element.setAttribute(attribute, new URL(value, pageUrl).href);
        } catch (error) {
            console.error("Could not resolve a preview resource URL:", error);
        }
    });

    return body;
}

async function extractPreview(html, pageUrl) {
    const page = new DOMParser().parseFromString(html, "text/html");
    const content = page.querySelector("main.post-content, main");
    const title =
        content?.querySelector(".post-title, h1")?.textContent.trim() ||
        page.querySelector('meta[property="og:title"]')?.content.trim() ||
        page.title.trim();

    const previewContent = extractPageContent(content, pageUrl);
    await window.initializeWikilinks(previewContent, pageUrl);
    return { title, content: previewContent };
}

function loadPreview(url) {
    const key = url.href;
    if (!previewCache.has(key)) {
        const requestUrl = new URL(url);
        requestUrl.hash = "";
        previewCache.set(
            key,
            fetch(requestUrl, {
                credentials: "same-origin",
                redirect: "follow",
            }).then((response) => {
                if (!response.ok) {
                    throw new Error(`Preview request failed (${response.status})`);
                }
                if (new URL(response.url).origin !== window.location.origin) {
                    throw new Error("Preview redirected outside this website");
                }
                return response.text().then((html) => extractPreview(html, response.url));
            }),
        );
    }
    return previewCache.get(key);
}

function positionPreview(link, previewElement) {
    const gap = 8;
    const linkRect = link.getBoundingClientRect();
    const previewRect = previewElement.getBoundingClientRect();
    const left = Math.max(
        8,
        Math.min(linkRect.left, window.innerWidth - previewRect.width - 8),
    );
    let top = linkRect.bottom + gap;

    if (top + previewRect.height > window.innerHeight - 8) {
        top = linkRect.top - previewRect.height - gap;
    }
    top = Math.max(8, top);

    previewElement.style.left = `${left}px`;
    previewElement.style.top = `${top}px`;
}

function renderPreview(entry, preview) {
    if (!previewStack.includes(entry)) {
        return;
    }

    const { link, element: previewElement } = entry;
    previewElement.replaceChildren();
    if (preview.title) {
        const heading = document.createElement("h2");
        heading.textContent = preview.title;
        previewElement.append(heading);
    }

    if (preview.content) {
        previewElement.append(preview.content.cloneNode(true));
    } else if (preview.excerpt) {
        const excerpt = document.createElement("p");
        excerpt.textContent = preview.excerpt;
        previewElement.append(excerpt);
    }
    positionPreview(link, previewElement);
}

function isDescendantEntry(entry, ancestor) {
    for (let parent = entry.parent; parent; parent = parent.parent) {
        if (parent === ancestor) {
            return true;
        }
    }
    return false;
}

function isWithinBranch(entry, target) {
    if (!(target instanceof Node)) {
        return false;
    }
    return previewStack.some(
        (candidate) =>
            (candidate === entry || isDescendantEntry(candidate, entry)) &&
            candidate.element.contains(target),
    );
}

function clearCloseTimersForTarget(target) {
    if (!(target instanceof Node)) {
        return;
    }
    for (const entry of previewStack) {
        if (entry.element.contains(target)) {
            for (let ancestor = entry; ancestor; ancestor = ancestor.parent) {
                clearTimeout(ancestor.closeTimer);
            }
        }
    }
}

function closeFrom(entry) {
    const index = previewStack.indexOf(entry);
    if (index < 0) {
        return;
    }
    for (const removed of previewStack.splice(index)) {
        clearTimeout(removed.closeTimer);
        removed.link.removeAttribute("aria-describedby");
        removed.element.remove();
    }
    if (entry.parent && previewStack.includes(entry.parent)) {
        scheduleClose(entry.parent, pointerTarget);
    }
}

function scheduleClose(entry, relatedTarget) {
    if (isWithinBranch(entry, relatedTarget)) {
        return;
    }
    clearTimeout(entry.closeTimer);
    entry.closeTimer = setTimeout(() => {
        if (
            !isWithinBranch(entry, pointerTarget) &&
            !entry.link.contains(pointerTarget) &&
            !isWithinBranch(entry, document.activeElement) &&
            !entry.link.contains(document.activeElement)
        ) {
            closeFrom(entry);
        }
    }, 120);
}

function showPreview(link) {
    const existing = previewStack.find((entry) => entry.link === link);
    if (existing) {
        clearTimeout(existing.closeTimer);
        return;
    }

    const isFootnote = link.matches("a.footnote-ref");
    const url = isFootnote ? null : getSameSiteUrl(link);
    if (!isFootnote && !url) {
        return;
    }

    const parentElement = link.closest(".wikilink-preview");
    const parent = parentElement
        ? previewStack.find((entry) => entry.element === parentElement)
        : null;
    const parentIndex = parent ? previewStack.indexOf(parent) : -1;
    const siblingIndex = previewStack.findIndex(
        (entry) => entry.parent === parent,
    );
    if (siblingIndex >= 0) {
        closeFrom(previewStack[siblingIndex]);
    }

    const element = document.createElement("aside");
    element.className = "wikilink-preview";
    element.id = `wikilink-preview-${previewStack.length + 1}`;
    element.setAttribute("role", "tooltip");
    element.style.zIndex = `${1000 + previewStack.length}`;
    const entry = { link, element, parent, closeTimer: undefined };
    previewStack.splice(parentIndex + 1, 0, entry);
    document.body.append(element);

    pendingLink = null;
    link.setAttribute("aria-describedby", element.id);

    const status = document.createElement("p");
    status.className = "wikilink-preview-status";
    status.textContent = "Loading preview…";
    element.append(status);
    positionPreview(link, element);

    Promise.resolve()
        .then(() => (isFootnote ? getFootnotePreview(link) : loadPreview(url)))
        .then((preview) => renderPreview(entry, preview))
        .catch((error) => {
            if (!previewStack.includes(entry)) {
                return;
            }
            console.error("Wikilink preview could not be loaded:", error);
            status.textContent = "Preview unavailable.";
            positionPreview(link, element);
        });
    element.addEventListener("pointerleave", (event) => {
        scheduleClose(entry, event.relatedTarget);
    });
}

document.addEventListener("pointerover", (event) => {
    pointerTarget = event.target;
    clearCloseTimersForTarget(event.target);
    const link = event.target.closest?.("a.wikilink, a.footnote-ref");
    if (!link || link.contains(event.relatedTarget)) {
        return;
    }
    if (previewStack.some((entry) => entry.link === link)) {
        return;
    }
    clearTimeout(openTimer);
    pendingLink = link;
    openTimer = setTimeout(() => {
        if (pendingLink === link) {
            showPreview(link);
        }
    }, previewDelay);
});

document.addEventListener("pointerout", (event) => {
    pointerTarget = event.relatedTarget;
    const link = event.target.closest?.("a.wikilink, a.footnote-ref");
    if (link && !link.contains(event.relatedTarget)) {
        if (pendingLink === link) {
            clearTimeout(openTimer);
            pendingLink = null;
        }
        const entry = previewStack.find((candidate) => candidate.link === link);
        if (entry) {
            scheduleClose(entry, event.relatedTarget);
        }
    }
});

document.addEventListener("focusin", (event) => {
    const link = event.target.closest?.("a.wikilink, a.footnote-ref");
    if (link) {
        clearTimeout(openTimer);
        pendingLink = null;
        showPreview(link);
    }
});

document.addEventListener("focusout", (event) => {
    const link = event.target.closest?.("a.wikilink, a.footnote-ref");
    if (link) {
        const entry = previewStack.find((candidate) => candidate.link === link);
        if (entry) {
            scheduleClose(entry, event.relatedTarget);
        }
    }
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && previewStack.length) {
        closeFrom(previewStack[0]);
    }
});

window.addEventListener("resize", () => {
    for (const entry of previewStack) {
        positionPreview(entry.link, entry.element);
    }
});

window.addEventListener(
    "scroll",
    () => {
        for (const entry of previewStack) {
            positionPreview(entry.link, entry.element);
        }
    },
    true,
);
