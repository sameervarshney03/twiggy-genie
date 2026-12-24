import { Router, type RequestHandler } from "express";
import { type ProfileService } from "../auth/profile-service.js";
import { HttpError } from "../middleware/error-handler.js";

export function createProfileRouter(params: {
  profileService: ProfileService;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  const { profileService, requireAuth } = params;

  router.get("/api/profile", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) {
        throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      }
      const profileResponse = await profileService.getProfile(req.auth.userId);
      res.status(200).json(profileResponse);
    })().catch(next);
  });

  router.patch("/api/profile", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) {
        throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      }
      const profileResponse = await profileService.updateProfile(req.auth.userId, req.body);
      res.status(200).json(profileResponse);
    })().catch(next);
  });

  return router;
}
