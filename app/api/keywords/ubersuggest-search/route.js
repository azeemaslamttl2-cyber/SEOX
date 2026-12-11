import { onRequest } from "../../../../functions/api/keywords/ubersuggest-search.js";

export const runtime = "nodejs";

export async function GET(request) {
  return onRequest({ request, env: process.env });
}

export async function POST(request) {
  return onRequest({ request, env: process.env });
}

export async function PATCH(request) {
  return onRequest({ request, env: process.env });
}

export async function OPTIONS(request) {
  return onRequest({ request, env: process.env });
}
