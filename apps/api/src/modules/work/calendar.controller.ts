import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type Collection, type EventDetails, type EventList, RemoveEventSchema, type Task, ZoneSchema } from '@dainas/shared-types';
import { IdPipe } from '../../common/id.pipe';
import { type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { CalendarService } from './calendar.service';
import { CollectionsService } from './collections.service';

const shown = ({ id, name, colour, space, items, canManage }: Collection): Collection => ({ id, name, colour, space, items, canManage });

@ApiTags('Calendar')
@UseGuards(SessionGuard)
@Controller('api/v1/calendars')
export class CalendarsController {
  constructor(@Inject(CollectionsService) private readonly collections: CollectionsService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: Collection[] }> {
    return { items: (await this.collections.list(req.auth!.userId, 'calendar')).map(shown) };
  }

  @Post()
  async create(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<Collection> {
    return shown(await this.collections.create(req.auth!.userId, 'calendar', body));
  }

  @Patch(':id')
  async change(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<Collection> {
    return shown(await this.collections.change(req.auth!.userId, 'calendar', id, body));
  }

  /** With all its events and tasks. */
  @Delete(':id')
  @HttpCode(204)
  remove(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.collections.remove(req.auth!.userId, 'calendar', id);
  }
}

@ApiTags('Calendar')
@UseGuards(SessionGuard)
@Controller('api/v1/events')
export class EventsController {
  constructor(@Inject(CalendarService) private readonly calendar: CalendarService) {}

  /** Every date between two moments, of all calendars. */
  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() query: unknown): Promise<EventList> {
    return this.calendar.events(req.auth!.userId, query);
  }

  @Post()
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<EventDetails> {
    return this.calendar.createEvent(req.auth!.userId, body);
  }

  @Get(':id')
  get(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Query('occurrence') occurrence?: string, @Query('zone') zone?: string): Promise<EventDetails> {
    return this.calendar.event(req.auth!.userId, id, occurrence ? String(occurrence) : null, ZoneSchema.parse(zone ?? 'UTC'));
  }

  @Put(':id')
  change(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<EventDetails> {
    return this.calendar.changeEvent(req.auth!.userId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.calendar.removeEvent(req.auth!.userId, id, body);
  }
}

@ApiTags('Tasks')
@UseGuards(SessionGuard)
@Controller('api/v1/tasks')
export class TasksController {
  constructor(@Inject(CalendarService) private readonly calendar: CalendarService) {}

  /** All open ones, and those that were done in the last 30 days. */
  @Get()
  list(@Req() req: AuthenticatedRequest, @Query('zone') zone?: string): Promise<{ items: Task[]; incomplete: boolean }> {
    return this.calendar.tasks(req.auth!.userId, ZoneSchema.parse(zone ?? 'UTC'));
  }

  @Post()
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<Task> {
    return this.calendar.createTask(req.auth!.userId, body);
  }

  @Put(':id')
  change(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<Task> {
    return this.calendar.changeTask(req.auth!.userId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.calendar.removeTask(req.auth!.userId, id, RemoveEventSchema.parse(body).version);
  }
}
