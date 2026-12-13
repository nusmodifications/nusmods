import path from 'node:path';
import Koa from 'koa';
import Router from 'koa-router';
import serve from 'koa-static';
import views from 'koa-views';
import { captureException } from '@sentry/node';

import _ from 'lodash';

import { image, openPage, pdf } from './render';
import type { ViewportOptions } from './render';
import { parseExportData } from './data';
import config from './config';
import type { State } from './types';

// Start router
const app = new Koa<State>();
const router = new Router();

router
  .get('/api/export/image', async (ctx) => {
    const { data, page } = ctx.state;
    const { height, width } = ctx.query;

    // Validate options
    let options: ViewportOptions = {
      pixelRatio: _.clamp(Number(ctx.query.pixelRatio) || 1, 1, 3),
    };

    if (
      height !== undefined &&
      width !== undefined &&
      !Number.isNaN(height) && // accept floats
      !Number.isNaN(width) && // accept floats
      Number(height) > 0 &&
      Number(width) > 0
    ) {
      options = {
        ...options,
        height: Number(height),
        width: Number(width),
      };
    }

    ctx.body = await image(page, data, options);
    ctx.attachment('My Timetable.png');
  })
  .get('/api/export/pdf', async (ctx) => {
    const { data, page } = ctx.state;

    ctx.body = await pdf(page, data);
    ctx.attachment('My Timetable.pdf');
  })
  .get('/debug', async (ctx) => {
    ctx.body = await ctx.state.page.content();
  });

// Error handling
const errorHandler: Koa.Middleware<State> = async (ctx, next) => {
  try {
    await next();

    if (ctx.status === 404) {
      await ctx.render('404');
      ctx.status = 404;
    }
  } catch (error) {
    const eventId = captureException(error.original || error);

    console.error(error);

    ctx.status = error.status || 500;

    if (ctx.status === 422) {
      await ctx.render('422');
    } else {
      await ctx.render('500', {
        dsn: config.sentryDsn,
        eventId,
      });
    }

    ctx.app.emit('error', error, ctx);
  }
};

app
  .use(
    views(__dirname + '/views', {
      extension: 'pug',
    }),
  )
  .use(serve(path.join(__dirname, '..', '..', 'public')))
  .use(errorHandler)
  .use(parseExportData)
  .use(openPage)
  .use(router.routes())
  .use(router.allowedMethods());

export default app;
