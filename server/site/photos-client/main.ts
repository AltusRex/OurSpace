/**
 * photos.js: the script for the photo library (/u/<me>/photos), a photo's page and Settings >
 * Profile. Every page it touches works without it; it only adds:
 *
 * - a drop zone that sends each picture on its own (POST /api/photos/upload) with a progress bar,
 *   and puts it straight into the grid;
 * - the library's selection count, "Select all" and shift-click ranges;
 * - the profile picture cropper: any [data-crop] button, "Use as profile picture" in the library,
 *   and "Upload a new picture" open it. The square is cut out here and sent to
 *   POST /photos/<id>/crop, where it's checked like any upload.
 *
 * It only ever talks to its own site. No inline script or style is needed (the site's CSP has none).
 */
import { CROP_OUT, MAX_ZOOM, MIN_ZOOM, cropRect, pan, startCrop, zoomTo, type CropState } from "./crop.js";

const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

interface Uploaded {
  id: number;
  ref: string;
  url: string;
  caption: string;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

/** Sends one picture, reporting progress. Resolves with the stored photo or rejects with a message. */
function sendPhoto(file: File, extra: Record<string, string>, progress: (fraction: number) => void): Promise<Uploaded> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.append("file", file);
    for (const [k, v] of Object.entries(extra)) if (v) body.append(k, v);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/photos/upload");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && progress(e.loaded / e.total);
    xhr.onerror = () => reject(new Error("The connection dropped. Try again."));
    xhr.onload = () => {
      const res = xhr.response as { photos?: Uploaded[]; error?: string } | null;
      if (xhr.status === 200 && res?.photos?.[0]) resolve(res.photos[0]);
      else reject(new Error(res?.error ?? (xhr.status === 401 ? "You've been signed out. Sign in again." : "That upload didn't come through. Try again.")));
    };
    xhr.send(body);
  });
}

/** A problem we can spot before sending anything. */
function precheck(file: File): string | null {
  if (file.type && !TYPES.has(file.type)) return "isn't a JPEG, PNG, GIF or WebP picture.";
  if (file.size > MAX_BYTES) return "is bigger than 8 MB.";
  return null;
}

async function postForm(path: string, fields: Record<string, string>): Promise<boolean> {
  const res = await fetch(path, { method: "POST", body: new URLSearchParams(fields), credentials: "same-origin", redirect: "manual" });
  return res.ok || res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
}

/* ---------------------------------------------------------------- the cropper */

let dialog: HTMLDialogElement | null = null;

/**
 * Opens the cropper on one of the member's photos. `whole` names what "Use whole photo" does when
 * the member doesn't want a crop. Resolves true once something was saved.
 */
function openCropper(photoId: number, src: string): Promise<boolean> {
  dialog?.remove();
  const VIEW = 320;
  const canvas = el("canvas", { width: VIEW * 2, height: VIEW * 2, className: "crop-view", tabIndex: 0 });
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Crop preview. Drag, or use the arrow keys, to move the square; use the slider or + and - to zoom.");
  const zoom = el("input", { type: "range", min: String(MIN_ZOOM), max: String(MAX_ZOOM), step: "0.01", value: "1", id: "crop-zoom" });
  const status = el("p", { className: "crop-status" });
  status.setAttribute("role", "status");
  const save = el("button", { type: "button", textContent: "Save profile picture" });
  const whole = el("button", { type: "button", className: "secondary", textContent: "Use the whole photo" });
  const cancel = el("button", { type: "button", className: "secondary", textContent: "Cancel" });
  const d = el(
    "dialog",
    { className: "cropper" },
    el("h2", { textContent: "Crop your profile picture" }),
    canvas,
    el("p", {}, el("label", { htmlFor: "crop-zoom", textContent: "Zoom " }), zoom),
    status,
    el("div", { className: "crop-buttons" }, save, whole, cancel),
  );
  d.setAttribute("aria-label", "Crop your profile picture");
  document.body.append(d);
  dialog = d;

  const img = new Image();
  // The content origin allows this page to read its photos' pixels (and nothing else).
  img.crossOrigin = "anonymous";
  let state: CropState | null = null;
  const ctx = canvas.getContext("2d")!;
  const draw = () => {
    ctx.fillStyle = "#222";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!state) return;
    const r = cropRect(state);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, r.sx, r.sy, r.size, r.size, 0, 0, canvas.width, canvas.height);
  };
  const set = (next: CropState) => {
    state = next;
    zoom.value = String(next.zoom);
    draw();
  };

  return new Promise((resolve) => {
    let done = false;
    const finish = (saved: boolean) => {
      if (done) return;
      done = true;
      d.close();
      d.remove();
      resolve(saved);
    };
    const busy = (on: boolean, text = "") => {
      for (const b of [save, whole, cancel]) b.disabled = on;
      status.textContent = text;
    };
    img.onload = () => set(startCrop(img.naturalWidth, img.naturalHeight));
    img.onerror = () => {
      status.textContent = "Couldn't load that photo for cropping. You can still use the whole photo.";
      save.disabled = true;
    };
    // A separate address from the grid's copy, so the browser fetches it with CORS.
    img.src = `${src}${src.includes("?") ? "&" : "?"}crop`;

    let drag: { x: number; y: number } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag || !state) return;
      set(pan(state, e.clientX - drag.x, e.clientY - drag.y, canvas.clientWidth || VIEW));
      drag = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener("pointerup", () => (drag = null));
    canvas.addEventListener("pointercancel", () => (drag = null));
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!state) return;
        e.preventDefault();
        set(zoomTo(state, state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
      },
      { passive: false },
    );
    canvas.addEventListener("keydown", (e) => {
      if (!state) return;
      const step = e.shiftKey ? 40 : 10;
      const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      if (moves[e.key]) set(pan(state, moves[e.key][0], moves[e.key][1], VIEW));
      else if (e.key === "+" || e.key === "=") set(zoomTo(state, state.zoom * 1.1));
      else if (e.key === "-") set(zoomTo(state, state.zoom / 1.1));
      else return;
      e.preventDefault();
    });
    zoom.addEventListener("input", () => state && set(zoomTo(state, Number(zoom.value))));
    d.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(false);
    });
    cancel.addEventListener("click", () => finish(false));
    whole.addEventListener("click", async () => {
      busy(true, "Saving…");
      if (await postForm(`/photos/${photoId}/picture`, {}).catch(() => false)) finish(true);
      else busy(false, "That didn't save. Try again.");
    });
    save.addEventListener("click", async () => {
      if (!state) return;
      busy(true, "Saving…");
      const out = el("canvas", { width: CROP_OUT, height: CROP_OUT });
      const r = cropRect(state);
      const o = out.getContext("2d")!;
      o.imageSmoothingQuality = "high";
      // JPEG unless the photo may have see-through parts.
      const type = /\.(png|gif|webp)(\?|$)/i.test(src) ? "image/png" : "image/jpeg";
      if (type === "image/jpeg") {
        o.fillStyle = "#fff";
        o.fillRect(0, 0, CROP_OUT, CROP_OUT);
      }
      o.drawImage(img, r.sx, r.sy, r.size, r.size, 0, 0, CROP_OUT, CROP_OUT);
      let blob: Blob | null = null;
      try {
        blob = await new Promise<Blob | null>((res) => out.toBlob(res, type, 0.9));
      } catch {
        blob = null;
      }
      if (!blob) return busy(false, "Your browser couldn't make the crop. Try “Use the whole photo”.");
      const body = new FormData();
      body.append("file", new File([blob], type === "image/png" ? "picture.png" : "picture.jpg", { type }));
      try {
        const res = await fetch(`/photos/${photoId}/crop`, { method: "POST", body, credentials: "same-origin" });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.ok) finish(true);
        else busy(false, json.error ?? "That didn't save. Try again.");
      } catch {
        busy(false, "The connection dropped. Try again.");
      }
    });
    d.showModal();
    canvas.focus();
    draw();
  });
}

async function cropThenReload(photoId: number, src: string, after?: string) {
  if (await openCropper(photoId, src)) {
    if (after) location.assign(after);
    else location.reload();
  }
}

/* ---------------------------------------------------------------- [data-crop] buttons */

for (const b of document.querySelectorAll<HTMLButtonElement>("button[data-crop]")) {
  b.hidden = false;
  b.addEventListener("click", (e) => {
    e.preventDefault();
    const back = b.form?.querySelector<HTMLInputElement>("input[name=back]")?.value;
    void cropThenReload(Number(b.dataset.crop), b.dataset.src ?? "", back === "settings" ? "/settings/profile" : undefined);
  });
}

/* ---------------------------------------------------------------- "Upload a new picture" */

for (const form of document.querySelectorAll<HTMLFormElement>("form[data-picture-upload]")) {
  const input = form.querySelector<HTMLInputElement>("input[type=file]")!;
  const button = form.querySelector<HTMLButtonElement>("[data-nojs]");
  if (button) button.hidden = true;
  const status = el("p", { className: "upload-status" });
  status.setAttribute("role", "status");
  const bar = el("progress", { max: 1, value: 0, hidden: true });
  form.append(bar, status);
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    const problem = precheck(file);
    if (problem) {
      status.textContent = `"${file.name}" ${problem}`;
      return;
    }
    bar.hidden = false;
    status.textContent = `Uploading ${file.name}…`;
    try {
      const photo = await sendPhoto(file, {}, (f) => (bar.value = f));
      status.textContent = "Uploaded. Now pick the square to show.";
      // Cancelling the crop still leaves the new photo in the library; "use whole" sets it uncropped.
      const saved = await openCropper(photo.id, photo.url);
      status.textContent = saved ? "Saved!" : "The photo is in your library. Pick it any time.";
      if (saved) location.reload();
    } catch (e) {
      status.textContent = (e as Error).message;
    } finally {
      bar.hidden = true;
      input.value = "";
    }
  });
}

/* ---------------------------------------------------------------- the library */

const library = document.querySelector<HTMLFormElement>("form[data-library]");
const grid = document.querySelector<HTMLUListElement>("[data-grid]");

function updateCount() {
  if (!library) return;
  const boxes = [...library.querySelectorAll<HTMLInputElement>("input[name=ids]")];
  const n = boxes.filter((b) => b.checked).length;
  library.querySelector("[data-count]")!.textContent = n ? `${n} selected` : "Tick photos to move, delete or use them.";
  library.classList.toggle("selecting", n > 0);
  const all = library.querySelector<HTMLButtonElement>("[data-select-all]");
  if (all) {
    all.hidden = !boxes.length;
    all.textContent = n && n === boxes.length ? "Select none" : "Select all";
  }
}

if (library) {
  let last: HTMLInputElement | null = null;
  library.addEventListener("click", (e) => {
    const box = e.target as HTMLInputElement;
    if (!(box instanceof HTMLInputElement) || box.name !== "ids") return;
    if (e.shiftKey && last && last !== box) {
      const boxes = [...library.querySelectorAll<HTMLInputElement>("input[name=ids]")];
      const [a, b] = [boxes.indexOf(last), boxes.indexOf(box)].sort((x, y) => x - y);
      for (const x of boxes.slice(a, b + 1)) x.checked = box.checked;
    }
    last = box;
    updateCount();
  });
  library.querySelector("[data-select-all]")?.addEventListener("click", () => {
    const boxes = [...library.querySelectorAll<HTMLInputElement>("input[name=ids]")];
    const on = !boxes.every((b) => b.checked);
    for (const b of boxes) b.checked = on;
    updateCount();
  });
  library.addEventListener("submit", (e) => {
    const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    const picked = [...library.querySelectorAll<HTMLInputElement>("input[name=ids]:checked")];
    const say = (text: string) => {
      e.preventDefault();
      library.querySelector("[data-count]")!.textContent = text;
    };
    if (!picked.length) return say("Tick at least one photo first.");
    if (submitter?.value === "picture") {
      if (picked.length !== 1) return say("Pick just one photo for your profile picture.");
      e.preventDefault();
      const li = picked[0].closest("li")!;
      void cropThenReload(Number(li.dataset.photo), li.dataset.src ?? "");
    }
    if (submitter?.value === "delete" && !library.querySelector<HTMLInputElement>("input[name=confirm]")?.checked) {
      say(`Tick "Yes, delete them" to delete ${picked.length === 1 ? "that photo" : `those ${picked.length} photos`}.`);
      library.querySelector<HTMLInputElement>("input[name=confirm]")?.focus();
    }
  });
  updateCount();
}

/** Puts a newly uploaded photo at the front of the grid, with its checkbox. */
function addTile(p: Uploaded) {
  if (!grid) return;
  document.querySelector("[data-empty]")?.remove();
  const li = el("li");
  li.dataset.photo = String(p.id);
  li.dataset.src = p.url;
  if (library) {
    const box = el("input", { type: "checkbox", className: "pick", name: "ids", value: String(p.id), id: `pick-${p.id}` });
    box.setAttribute("aria-label", `Select ${p.caption || `photo ${p.id}`}`);
    li.append(box);
  }
  li.append(el("a", { href: `/photos/${p.id}` }, el("img", { src: p.url, alt: p.caption || "Photo" })));
  li.classList.add("fresh");
  grid.prepend(li);
  updateCount();
}

/* ---------------------------------------------------------------- the drop zone */

for (const form of document.querySelectorAll<HTMLFormElement>("form[data-uploader]")) {
  const input = form.querySelector<HTMLInputElement>("input[type=file]")!;
  const zone = form.querySelector<HTMLElement>(".dropzone")!;
  const list = form.querySelector<HTMLUListElement>(".upload-list")!;
  const button = form.querySelector<HTMLButtonElement>("[data-nojs]");
  if (button) button.hidden = true;
  input.required = false;
  input.classList.add("visually-hidden");
  form.classList.add("enhanced");

  const queue: (() => Promise<void>)[] = [];
  let running = 0;
  const pump = () => {
    while (running < 2 && queue.length) {
      running++;
      void queue.shift()!().finally(() => {
        running--;
        pump();
      });
    }
  };

  const add = (files: Iterable<File>) => {
    const extra = {
      album_id: form.querySelector<HTMLSelectElement>("[name=album_id]")?.value ?? "",
      caption: form.querySelector<HTMLInputElement>("[name=caption]")?.value ?? "",
    };
    for (const file of files) {
      const bar = el("progress", { max: 1, value: 0 });
      const note = el("span", { className: "upload-note", textContent: "Waiting…" });
      const row = el("li", {}, el("span", { className: "upload-name", textContent: file.name }), bar, note);
      list.prepend(row);
      const problem = precheck(file);
      if (problem) {
        bar.remove();
        note.textContent = `Not uploaded: it ${problem}`;
        row.classList.add("failed");
        continue;
      }
      queue.push(async () => {
        note.textContent = "Uploading…";
        try {
          const photo = await sendPhoto(file, extra, (f) => (bar.value = f));
          bar.value = 1;
          note.textContent = "Saved. ";
          const use = el("button", { type: "button", className: "small secondary", textContent: "Use as profile picture" });
          use.addEventListener("click", () => void cropThenReload(photo.id, photo.url));
          note.append(use);
          row.classList.add("done");
          addTile(photo);
        } catch (e) {
          bar.remove();
          note.textContent = `Not uploaded: ${(e as Error).message}`;
          row.classList.add("failed");
        }
      });
    }
    pump();
  };

  input.addEventListener("change", () => {
    if (input.files?.length) add([...input.files]);
    input.value = "";
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (input.files?.length) add([...input.files]);
  });
  for (const t of ["dragenter", "dragover"])
    form.addEventListener(t, (e) => {
      const de = e as DragEvent;
      if (!de.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      zone.classList.add("over");
    });
  for (const t of ["dragleave", "drop"]) form.addEventListener(t, () => zone.classList.remove("over"));
  form.addEventListener("drop", (e) => {
    const files = (e as DragEvent).dataTransfer?.files;
    if (!files?.length) return;
    e.preventDefault();
    add([...files]);
  });
}
