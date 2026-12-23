// A stand-in for Cloudflare Access (tests only): node fake-access.js <port>. The key it signs with is made on
// start and lives in memory. GET /certs is the public keys; GET /mint?<claim>=<value> signs a token.
//   mint: iss, aud, email, exp and nbf (seconds from now); alg=none|HS256, kid=<other>, key=other to spoil it.
const crypto = require("crypto");
const http = require("http");

const make = () => crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const good = make(), other = make();
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x/");
  const q = Object.fromEntries(u.searchParams);
  if (u.pathname === "/certs") {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ keys: [{ ...good.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] }));
  }
  if (u.pathname !== "/mint") return res.writeHead(404).end();
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: q.iss, aud: [q.aud], iat: now, exp: now + Number(q.exp || 3600), sub: "s" };
  if (q.email !== "") claims.email = q.email || "worker@example.com";
  if (q.nbf) claims.nbf = now + Number(q.nbf);
  const alg = q.alg || "RS256";
  const body = b64({ alg, kid: q.kid || "k1", typ: "JWT" }) + "." + b64(claims);
  let sig = "";
  if (alg === "RS256") sig = crypto.sign("RSA-SHA256", Buffer.from(body), (q.key === "other" ? other : good).privateKey).toString("base64url");
  if (alg === "HS256") sig = crypto.createHmac("sha256", good.publicKey.export({ type: "spki", format: "pem" })).update(body).digest("base64url");
  res.end(body + "." + sig);
}).listen(Number(process.argv[2]), "127.0.0.1");
