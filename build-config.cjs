const fs = require("fs");
const path = require("path");

const outDir = path.join(__dirname, "public");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const staticFiles = [
  "index.html",
  "style.css",
  "script.js",
  "paper-matte.svg"
];

for (const file of staticFiles) {
  if (fs.existsSync(file)) {
    fs.copyFileSync(file, path.join(outDir, file));
  }
}

const env = {
  FIREBASE_API_KEY: process.env.FIREBASE_API_KEY || "",
  FIREBASE_AUTH_DOMAIN: process.env.FIREBASE_AUTH_DOMAIN || "",
  FIREBASE_DATABASE_URL: process.env.FIREBASE_DATABASE_URL || "",
  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || "",
  FIREBASE_STORAGE_BUCKET: process.env.FIREBASE_STORAGE_BUCKET || "",
  FIREBASE_MESSAGING_SENDER_ID: process.env.FIREBASE_MESSAGING_SENDER_ID || "",
  FIREBASE_APP_ID: process.env.FIREBASE_APP_ID || "",
  FIREBASE_MEASUREMENT_ID: process.env.FIREBASE_MEASUREMENT_ID || "",
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-helium"
};

fs.writeFileSync(
  path.join(outDir, "config.js"),
  `window.ENV = ${JSON.stringify(env, null, 2)};\n`
);

console.log("Built public/ and generated public/config.js (GEMINI_API_KEY kept server-side).");
