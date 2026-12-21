import type { RequestHandler, Router } from 'express';
import { Router as createRouter } from 'express';
import {
  createLocation,
  deleteLocation,
  getLocation,
  listLocations,
  updateWeather,
} from '../db.js';
import { CROSS_ORIGIN_REJECTION_DETAIL, isSameOriginRequest } from '../sameOrigin.js';
import { createSessionMiddleware, getVisitorId } from '../visitors.js';
import {
  SingaporeWeatherClient,
  WeatherProviderError,
  type ForecastArea,
  type WeatherSnapshot,
} from '../weather.js';
import { logger } from '../logger.js';

export interface WeatherClient {
  getCurrentWeather(latitude: number, longitude: number): Promise<WeatherSnapshot>;
  getForecastAreas(): Promise<ForecastArea[]>;
}

interface LocationsRouterOptions {
  weatherClient?: WeatherClient;
}

export function createLocationsRouter(options: LocationsRouterOptions = {}): Router {
  const router: Router = createRouter();
  const weatherClient =
    options.weatherClient ?? new SingaporeWeatherClient({ apiKey: process.env.WEATHER_API_KEY });

  router.get('/forecast-areas', async (_request, response, next) => {
    try {
      response.json({ areas: await weatherClient.getForecastAreas() });
    } catch (error) {
      if (error instanceof WeatherProviderError) {
        response.status(502).json({ detail: error.message });
        return;
      }
      next(error);
    }
  });

  const sessionMiddleware = createSessionMiddleware();
  const locationSessionMiddleware: RequestHandler = (request, response, next) => {
    response.setHeader('Cache-Control', 'private, no-store');
    if (!isSameOriginRequest(request)) {
      response.status(403).json({ detail: CROSS_ORIGIN_REJECTION_DETAIL });
      return;
    }
    void sessionMiddleware(request, response, next);
  };
  router.use('/locations', locationSessionMiddleware);

  router.get('/locations', async (request, response, next) => {
    try {
      const visitorId = getVisitorId(request);
      response.json({ locations: await listLocations(visitorId) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/locations', async (request, response, next) => {
    try {
      const visitorId = getVisitorId(request);
      const latitude = Number(request.body?.latitude);
      const longitude = Number(request.body?.longitude);

      if (Number.isNaN(latitude) || Number.isNaN(longitude)) {
        response.status(422).json({ detail: 'latitude and longitude are required' });
        return;
      }
      if (!(1.1 <= latitude && latitude <= 1.5 && 103.6 <= longitude && longitude <= 104.1)) {
        response.status(422).json({
          detail: 'Coordinates must be within Singapore (lat 1.1-1.5, lon 103.6-104.1)',
        });
        return;
      }

      const location = await createLocation(visitorId, latitude, longitude);

      try {
        const snapshot = await weatherClient.getCurrentWeather(
          location.latitude,
          location.longitude,
        );
        const updated = await updateWeather(visitorId, location.id, snapshot);
        response.status(201).json(updated ?? location);
      } catch (error) {
        if (!(error instanceof WeatherProviderError)) throw error;
        logger.warn(
          { err: error, locationId: location.id },
          'weather refresh failed after location create',
        );
        response.status(201).json(location);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'DuplicateLocationError') {
        logger.warn({ err: error }, 'duplicate location rejected');
        response.status(409).json({ detail: error.message });
        return;
      }
      next(error);
    }
  });

  router.get('/locations/:locationId', async (request, response, next) => {
    try {
      const visitorId = getVisitorId(request);
      const location = await getLocation(visitorId, Number(request.params.locationId));
      if (!location) {
        response.status(404).json({ detail: 'Location not found' });
        return;
      }
      response.json(location);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/locations/:locationId', async (request, response, next) => {
    try {
      const visitorId = getVisitorId(request);
      // Number() also accepts '1e0', '0x1', '+1' and ' 1 ', which would alias a real row.
      // Require plain digits so only the canonical id can delete a location.
      const idParam = request.params.locationId;
      const locationId = Number(idParam);
      const deleted = /^\d+$/.test(idParam) && (await deleteLocation(visitorId, locationId));
      if (!deleted) {
        response.status(404).json({ detail: 'Location not found' });
        return;
      }
      logger.info({ locationId }, 'location deleted');
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.post('/locations/:locationId/refresh', async (request, response, next) => {
    try {
      const visitorId = getVisitorId(request);
      const locationId = Number(request.params.locationId);
      const location = await getLocation(visitorId, locationId);
      if (!location) {
        response.status(404).json({ detail: 'Location not found' });
        return;
      }

      const snapshot = await weatherClient.getCurrentWeather(location.latitude, location.longitude);
      const updated = await updateWeather(visitorId, locationId, snapshot);
      if (!updated) {
        response.status(404).json({ detail: 'Location not found' });
        return;
      }
      response.json(updated);
    } catch (error) {
      if (error instanceof WeatherProviderError) {
        response.status(502).json({ detail: error.message });
        return;
      }
      next(error);
    }
  });

  return router;
}
