import { onRequest } from "../../../../functions/api/ubersuggest-mcp.js";

export const runtime = "nodejs";

export async function GET(request) {
  return onRequest({ request, env: process.env });
}
