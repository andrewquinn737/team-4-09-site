// Where finished field photos are kept.
//   Production: a private S3 bucket (FIELD_PHOTO_BUCKET). The Beanstalk servers' IAM role
//   may put and get objects in that bucket only. Photos are never public in S3; the
//   admin site streams them to logged-in staff.
//   Local development (no bucket set): a folder on disk, so the app can be tested offline.
const fs = require("fs");
const path = require("path");

const BUCKET = process.env.FIELD_PHOTO_BUCKET || "";
const LOCAL_DIR = path.join(__dirname, "..", ".field-photos");
let s3 = null;

function client() {
  if (!s3) {
    const { S3Client } = require("@aws-sdk/client-s3");
    s3 = new S3Client({ region: process.env.AWS_REGION || "us-east-1" });
  }
  return s3;
}

async function put(key, buffer, mime) {
  if (BUCKET) {
    const { PutObjectCommand } = require("@aws-sdk/client-s3");
    await client().send(new PutObjectCommand({
      Bucket: BUCKET, Key: key, Body: buffer, ContentType: mime, ServerSideEncryption: "AES256",
    }));
    return;
  }
  // On AWS, a server's own disk is wiped when Beanstalk replaces it, so never store photos
  // there. Refusing here leaves the photo's chunks in the database and on the phone, which
  // keeps retrying until FIELD_PHOTO_BUCKET is configured.
  if (/\.rds\.amazonaws\.com$/.test(process.env.DB_HOST || "")) {
    throw new Error("FIELD_PHOTO_BUCKET is not configured; refusing to store field photos on the server's disk.");
  }
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  fs.writeFileSync(path.join(LOCAL_DIR, key.replace(/[^\w.-]/g, "_")), buffer);
}

// Returns a Buffer, or null if the photo isn't there.
async function get(key) {
  if (BUCKET) {
    const { GetObjectCommand } = require("@aws-sdk/client-s3");
    try {
      const out = await client().send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      return Buffer.from(await out.Body.transformToByteArray());
    } catch (err) {
      if (err.name === "NoSuchKey") return null;
      throw err;
    }
  }
  const file = path.join(LOCAL_DIR, key.replace(/[^\w.-]/g, "_"));
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

module.exports = { put, get, usingS3: Boolean(BUCKET) };
