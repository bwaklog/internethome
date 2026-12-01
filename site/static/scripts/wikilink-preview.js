const previewCache = new Map();
const previewDelay = 250;
const previewElement = document.createElement("aside");

previewElement.className = "wikilink-preview";
previewElement.id = "wikilink-preview";
previewElement.setAttribute("role", "tooltip");
previewElement.hidden = true;
document.body.append(previewElement);

let activeLink = null;
let pendingLink = null;
let openTimer;
let closeTimer;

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

    const footnote = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!footnote) {
        throw new Error(`Footnote target not found: ${hash}`);
    }

    const content = document.createDocumentFragment();
    for (const child of footnote.childNodes) {
        content.append(child.cloneNode(true));
    }
    content.querySelectorAll(".footnote-backref").forEach((backlink) => {
        backlink.remove();
    });

    return { content };
}

function extractPreview(html) {
    const page = new DOMParser().parseFromString(html, "text/html");
    const content = page.querySelector("main.post-content, main");
    const title =
        content?.querySelector(".post-title, h1")?.textContent.trim() ||
        page.querySelector('meta[property="og:title"]')?.content.trim() ||
        page.title.trim();
    const description =
        page.querySelector('meta[name="description"]')?.content.trim() || "";

    if (description) {
        return { title, excerpt: description };
    }

    const paragraphs = content
        ? Array.from(content.querySelectorAll("p"))
            .filter((paragraph) => !paragraph.closest("header, footer, nav"))
            .map((paragraph) => paragraph.textContent.trim())
            .filter(Boolean)
        : [];
    const excerpt = (paragraphs[0] || content?.textContent.trim() || "")
        .replace(/\s+/g, " ")
        .slice(0, 360);

    return { title, excerpt };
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
                return response.text().then(extractPreview);
            }),
        );
    }
    return previewCache.get(key);
}

function positionPreview(link) {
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

function renderPreview(link, preview) {
    if (activeLink !== link) {
        return;
    }

    previewElement.replaceChildren();
    if (preview.title) {
        const heading = document.createElement("h2");
        heading.textContent = preview.title;
        previewElement.append(heading);
    }

    if (preview.content) {
        previewElement.append(preview.content);
    } else if (preview.excerpt) {
        const excerpt = document.createElement("p");
        excerpt.textContent = preview.excerpt;
        previewElement.append(excerpt);
    }
    positionPreview(link);
}

function showPreview(link) {
    const isFootnote = link.matches("a.footnote-ref");
    const url = isFootnote ? null : getSameSiteUrl(link);
    if (!isFootnote && !url) {
        return;
    }

    if (activeLink && activeLink !== link) {
        activeLink.removeAttribute("aria-describedby");
    }
    activeLink = link;
    pendingLink = null;
    link.setAttribute("aria-describedby", previewElement.id);
    previewElement.replaceChildren();

    const status = document.createElement("p");
    status.className = "wikilink-preview-status";
    status.textContent = "Loading preview…";
    previewElement.append(status);
    previewElement.hidden = false;
    positionPreview(link);

    Promise.resolve()
        .then(() => (isFootnote ? getFootnotePreview(link) : loadPreview(url)))
        .then((preview) => renderPreview(link, preview))
        .catch((error) => {
            if (activeLink !== link) {
                return;
            }
            console.error("Wikilink preview could not be loaded:", error);
            status.textContent = "Preview unavailable.";
            positionPreview(link);
        });
}

function hidePreview() {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    pendingLink = null;
    if (activeLink) {
        activeLink.removeAttribute("aria-describedby");
    }
    activeLink = null;
    previewElement.hidden = true;
}

function scheduleClose() {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
        if (
            !previewElement.matches(":hover") &&
            !activeLink?.matches(":hover") &&
            !activeLink?.matches(":focus")
        ) {
            hidePreview();
        }
    }, 100);
}

document.addEventListener("pointerover", (event) => {
    const link = event.target.closest?.("a.wikilink, a.footnote-ref");
    if (!link || link.contains(event.relatedTarget)) {
        return;
    }
    clearTimeout(closeTimer);
    if (activeLink === link) {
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
    const link = event.target.closest?.("a.wikilink, a.footnote-ref");
    if (link && !link.contains(event.relatedTarget)) {
        if (pendingLink === link) {
            clearTimeout(openTimer);
            pendingLink = null;
        }
        scheduleClose();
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
    if (event.target.closest?.("a.wikilink, a.footnote-ref")) {
        scheduleClose();
    }
});

previewElement.addEventListener("pointerenter", () => {
    clearTimeout(closeTimer);
});
previewElement.addEventListener("pointerleave", scheduleClose);

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && activeLink) {
        hidePreview();
    }
});

window.addEventListener("resize", () => {
    if (activeLink) {
        positionPreview(activeLink);
    }
});

window.addEventListener(
    "scroll",
    () => {
        if (activeLink) {
            positionPreview(activeLink);
        }
    },
    true,
);
