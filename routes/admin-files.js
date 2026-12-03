// Upload endpoints for the admin's photo and PDF pickers (public/js/uploader.js).
// The browser sends the file itself as the request body (photos already resized), with the
// session's CSRF token in a header. Editors and admins only. Returns JSON.
const express = require("express");
const { csrf } = require("../lib/auth");
const { audit } = require("../lib/dbadmin");
const files = require("../lib/files");

const router = express.Router();
const raw = (limit) => express.raw({ type: () => true, limit });

for (const kind of ["photo", "document"]) {
  router.post(`/${kind}`, raw(kind === "photo" ? "5mb" : "16mb"), csrf, async (req, res) => {
    try {
      const original = decodeURIComponent(String(req.get("x-file-name") || "")).slice(0, 200);
      const out = await files.save(kind, req.body, original, req.session.user.id);
      if (out.error) return res.status(400).json(out);
      await audit(req, "upload", "site_files", out.name, { kind, original, size: out.size });
      res.json({ name: out.name, url: kind === "photo" ? `/img/photos/${out.name}` : `/files/${out.name}` });
    } catch (err) {
      console.error("upload failed:", err.message);
      res.status(500).json({ error: "The upload didn't save. Try again." });
    }
  });
}

// Too large: express.raw rejects before the handler runs.
router.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") return res.status(413).json({ error: "That file is too large." });
  next(err);
});

module.exports = router;
