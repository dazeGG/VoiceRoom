import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Value } from 'typebox/value';
import { DesktopAdoptionReport } from '@voiceroom/shared/contracts/desktop-telemetry';
import { Failure } from '@voiceroom/shared/contracts/http';
import {
  AcquisitionReport,
  MetricsRange,
  MetricsReport,
  PeoplePage,
  PeopleQuery,
  PersonDetail,
  PersonParams,
  RoomCreationReport
} from '@voiceroom/shared/contracts/metrics';
import { RStatisticsSummary } from '@voiceroom/shared/contracts/r-beta';
import type { ApiContext } from '../../app/context.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { createMetricsReportService } from './metrics-report.service.ts';
import type { createMetricsDesktopService } from './metrics-desktop.service.ts';
import type { createMetricsRService } from './metrics-r.service.ts';
import type { createPeopleService } from './people.service.ts';
import type { createSiteAcquisitionService } from './site-acquisition.service.ts';
import type { createRoomCreationReport } from './metrics-room-creation.service.ts';

type Deps = {
  metrics: ReturnType<typeof createMetricsReportService>;
  desktop: ReturnType<typeof createMetricsDesktopService>;
  r: ReturnType<typeof createMetricsRService>;
  acquisition: ReturnType<typeof createSiteAcquisitionService>;
  roomCreation: ReturnType<typeof createRoomCreationReport>;
  people: ReturnType<typeof createPeopleService>;
  staffUserId(request: FastifyRequest, reply: FastifyReply): Promise<string | null>;
};

const noStore = async (_request: FastifyRequest, reply: FastifyReply) => {
  reply.header('Cache-Control', 'no-store');
};

function deny(): never {
  throw new DomainError('platform_admin_required', 403, 'Platform administrator access required');
}

export function registerMetricsReportRoutes(root: FastifyInstance, _ctx: ApiContext, deps: Deps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const errors = { '4xx': Failure, '5xx': Failure };

  app.get(
    '/api/admin/metrics',
    {
      schema: { querystring: MetricsRange, response: { 200: MetricsReport, ...errors } }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      return (await deps.metrics.report(actor, request.query)) ?? deny();
    }
  );

  app.get(
    '/api/admin/metrics/acquisition',
    {
      onRequest: noStore,
      schema: { querystring: MetricsRange, response: { 200: AcquisitionReport, ...errors } }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      return (await deps.acquisition(actor, request.query)) ?? deny();
    }
  );

  app.get(
    '/api/admin/metrics/room-creation',
    {
      onRequest: noStore,
      schema: { querystring: MetricsRange, response: { 200: RoomCreationReport, ...errors } }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      return (await deps.roomCreation(actor, request.query)) ?? deny();
    }
  );

  app.get(
    '/api/admin/metrics/desktop',
    {
      onRequest: noStore,
      schema: { querystring: MetricsRange, response: { 200: DesktopAdoptionReport, ...errors } }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      return (await deps.desktop(actor, request.query)) ?? deny();
    }
  );

  app.get(
    '/api/admin/metrics/r',
    {
      onRequest: noStore,
      schema: { querystring: MetricsRange, response: { 200: RStatisticsSummary, ...errors } }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      return (await deps.r(actor, request.query)) ?? deny();
    }
  );

  app.get(
    '/api/admin/people',
    {
      onRequest: noStore,
      // Reject unsupported filters before the global validator can strip them.
      validatorCompiler: () => (data: unknown) =>
        Value.Check(PeopleQuery, data) ? { value: data } : { error: new Error('Invalid People query') },
      schema: { querystring: PeopleQuery, response: { 200: PeoplePage, ...errors } }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      const page = (await deps.people.list(actor, request.query)) ?? deny();
      return { ok: true as const, ...page };
    }
  );

  app.get(
    '/api/admin/people/:ref',
    {
      onRequest: noStore,
      schema: { params: PersonParams, response: { 200: PersonDetail, ...errors } }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      const detail = await deps.people.detail(actor, request.params.ref);
      if (detail === null) return deny();
      if (!detail) throw new DomainError('not_found', 404, 'Person not found');
      return { ok: true as const, ...detail };
    }
  );
}
