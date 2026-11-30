import { RequestMethod } from '@nestjs/common';

/** Routes that need the private API key (ApiKeyMiddleware). Covered by protected-routes.spec.ts. */
export const PROTECTED_ROUTES = [
  { path: '/admin/*path', method: RequestMethod.ALL },
  { path: '/ethscriptions/*path', method: RequestMethod.POST },
  { path: '/notifications/*path', method: RequestMethod.POST },
  { path: '/bridge-l1/*path', method: RequestMethod.POST },
  { path: '/queue/*path', method: RequestMethod.POST },
];
