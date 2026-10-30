/**
 * Centralized Error Response & Formatting for API Gateway
 */

export interface ApiSuccessResponse<T = any> {
  success: true;
  data: T;
  meta?: {
    requestId?: string;
    timestamp?: string;
    page?: number;
    total?: number;
  };
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: any;
  };
  meta?: {
    requestId?: string;
    timestamp?: string;
  };
}

export function createSuccessResponse<T>(
  data: T,
  meta?: Record<string, any>,
  status: number = 200,
  headers: HeadersInit = {}
): Response {
  const body: ApiSuccessResponse<T> = {
    success: true,
    data,
    meta: {
      timestamp: new Date().toISOString(),
      ...meta,
    },
  };

  const finalHeaders = new Headers(headers);
  finalHeaders.set('Content-Type', 'application/json');

  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: finalHeaders,
  });
}

export function createErrorResponse(
  code: string,
  message: string,
  status: number = 400,
  details?: any,
  meta?: Record<string, any>,
  headers: HeadersInit = {}
): Response {
  const body: ApiErrorResponse = {
    success: false,
    error: {
      code,
      message,
      details,
    },
    meta: {
      timestamp: new Date().toISOString(),
      ...meta,
    },
  };

  const finalHeaders = new Headers(headers);
  finalHeaders.set('Content-Type', 'application/json');

  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: finalHeaders,
  });
}
