import { onRequest } from "../../../functions/api/ubersuggest-mcp.js";

export const runtime = "nodejs";

const handle = (request) => onRequest({ request, env: process.env });
export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
