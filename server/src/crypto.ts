import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const randomToken = () => randomBytes(32).toString("base64url");
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const deriveKey = (secret: string, purpose: string) => Buffer.from(hkdfSync("sha256", secret, "", purpose, 32));

/** AES-256-GCM; the result is iv | tag | ciphertext. */
export function encrypt(secret: string, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret, "credentials"), iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function decrypt(secret: string, data: string): string {
  const raw = Buffer.from(data, "base64");
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret, "credentials"), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

const hmac = (secret: string, body: string) =>
  createHmac("sha256", deriveKey(secret, "signed-links")).update(body).digest("base64url");

export function sign(secret: string, value: object): string {
  const body = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${body}.${hmac(secret, body)}`;
}

export function verifySigned(secret: string, token: string): unknown {
  const [body = "", signature = ""] = token.split(".");
  const expected = Buffer.from(hmac(secret, body));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
}
