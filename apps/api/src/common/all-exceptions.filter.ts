import {
  ArgumentsHost,
  Catch,
  HttpException,
  Injectable,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import { ErrorLogsService } from '../error-logs/error-logs.service';
import type { AuthUser } from '../auth/types/auth-user';

@Catch()
@Injectable()
export class AllExceptionsFilter extends BaseExceptionFilter {
  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly errors: ErrorLogsService,
  ) {
    super(adapterHost.httpAdapter);
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<any>();
    const status =
      exception instanceof HttpException ? exception.getStatus() : 500;

    if (!(exception instanceof HttpException) || status >= 500) {
      const user = request?.user as AuthUser | undefined;
      const error = exception instanceof Error ? exception : new Error(String(exception));
      void this.errors.logServerError({
        tenantId: user?.tenantId ?? null,
        source: 'backend',
        severity: status >= 500 ? 'error' : 'warning',
        errorTitle: `${request?.method ?? 'REQUEST'} ${request?.originalUrl ?? request?.url ?? ''}`.trim(),
        message: error.message || 'Unhandled backend error',
        stackTrace: error.stack ?? null,
        routeOrEndpoint: request?.originalUrl ?? request?.url ?? null,
        httpMethod: request?.method ?? null,
        requestPayload: request?.body ?? null,
        userContext: user
          ? {
              id: user.id,
              name: user.name,
              role: user.role,
              clientId: user.clientId ?? null,
            }
          : null,
      });
    }

    super.catch(exception, host);
  }
}
