import { readFileSync, rmSync } from "node:fs";
import type { RouteDeps } from "../app.ts";
import { RAW } from "../app.ts";
import { UnsupportedFile } from "../docs/parse.ts";
import { DuplicateDocument, MAX_UPLOAD, processDocument, saveUpload } from "../ingest.ts";
import { HttpError, int, readRaw, type Router } from "../http.ts";
import { overview } from "../insights.ts";
import { searchPassages } from "../search/index.ts";

export function documentRoutes(router: Router, deps: RouteDeps): void {
  const { store, embedder } = deps;
  const ingestDeps = { store, embedder, ai: deps.ai, filesDir: deps.config.filesDir };

  router
    .get("/api/overview", ({ user }) => overview(store, user!))

    .get("/api/documents", ({ user }) => store.listDocuments(user!.id))

    .post("/api/documents", async ({ req, user }) => {
      const filename = decodeURIComponent(String(req.headers["x-filename"] ?? "")).trim();
      if (!filename) throw new HttpError(400, "Missing X-Filename header");
      const data = await readRaw(req, MAX_UPLOAD);
      if (data.length === 0) throw new HttpError(400, "The file is empty.");
      let id: number;
      try {
        id = saveUpload(ingestDeps, user!.id, filename, data);
      } catch (err) {
        if (err instanceof UnsupportedFile) throw new HttpError(415, err.message);
        if (err instanceof DuplicateDocument) throw new HttpError(409, `${err.message} (document ${err.documentId})`);
        throw err;
      }
      // Reading can take a few seconds with Claude; the client polls the list.
      void processDocument(ingestDeps, user!.id, id, data);
      return store.getDocument(user!.id, id);
    })

    .get("/api/documents/:id", ({ user, params }) => {
      const doc = store.getDocument(user!.id, int(params.id));
      if (!doc) throw new HttpError(404, "Document not found");
      return { ...doc, deadlines: store.deadlines(user!.id, { documentId: doc.id, status: "all" }) };
    })

    .get("/api/documents/:id/file", ({ user, params, res, url }) => {
      const file = store.storagePath(user!.id, int(params.id));
      if (!file) throw new HttpError(404, "Document not found");
      const data = readFileSync(file.storage);
      // PDFs and images may be shown inline in the viewer; everything else downloads.
      const inline = url.searchParams.get("inline") === "1" && /^(application\/pdf|image\/)/.test(file.mime);
      res.writeHead(200, {
        "content-type": file.mime,
        "content-length": data.length,
        "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        "cache-control": "private, no-store",
        // Sandbox the original so an uploaded file can never run script on our origin.
        "content-security-policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      });
      res.end(data);
      return RAW;
    })

    .post("/api/documents/:id/reprocess", async ({ user, params }) => {
      const id = int(params.id);
      const file = store.storagePath(user!.id, id);
      if (!file) throw new HttpError(404, "Document not found");
      store.updateDocument(user!.id, id, { status: "processing", error: null });
      return processDocument(ingestDeps, user!.id, id, readFileSync(file.storage));
    })

    .delete("/api/documents/:id", ({ user, params }) => {
      const id = int(params.id);
      const file = store.storagePath(user!.id, id);
      if (!file || !store.deleteDocument(user!.id, id)) throw new HttpError(404, "Document not found");
      rmSync(file.storage, { force: true });
      store.log(user!.id, "user", "delete", `Deleted ${file.filename}`);
      return { ok: true };
    })

    .get("/api/search", async ({ user, url }) => {
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 300);
      if (!q) return [];
      return searchPassages(store, embedder, user!.id, q, { k: 12 });
    })

    .get("/api/activity", ({ user }) => store.activity(user!.id, 40));
}
