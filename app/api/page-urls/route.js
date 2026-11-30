import { onRequest } from "../../../functions/api/page-urls.js";

export const runtime = "nodejs";

const handle = (request) => onRequest({ request, env: process.env });

export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
