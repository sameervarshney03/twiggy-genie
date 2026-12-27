import { handleSameOriginApiProxy } from "@/lib/proxy-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ path: string[] }>;
};

async function forward(request: Request, context: RouteContext): Promise<Response> {
  const { path } = await context.params;
  return handleSameOriginApiProxy({
    request,
    pathSegments: path,
  });
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}

export async function PUT(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}

export async function PATCH(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}

export async function DELETE(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}

export async function OPTIONS(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}
