import express from "express";
import { customer } from "@/middlewares/auth";
import { authLimiter, otpLimiter } from "@/middlewares/rateLimiter";
import validateRequest from "@/middlewares/validateRequest";
import { CustomerController } from "./customer.controller";
import { CustomerValidation } from "./customer.validation";

// /customer — storefront customers (phone + OTP, Google or Facebook login)
const router = express.Router();

// login (public)
router.post(
  "/otp/send",
  otpLimiter,
  validateRequest(CustomerValidation.sendOtpSchema),
  CustomerController.sendOtp
);
router.post(
  "/otp/verify",
  authLimiter,
  validateRequest(CustomerValidation.verifyOtpSchema),
  CustomerController.verifyOtp
);
router.post(
  "/social-login",
  authLimiter,
  validateRequest(CustomerValidation.socialLoginSchema),
  CustomerController.socialLogin
);
router.post(
  "/refresh-token",
  validateRequest(CustomerValidation.refreshSchema),
  CustomerController.refreshToken
);

// logged-in customer
router.post("/logout", customer, CustomerController.logout);
router.get("/me", customer, CustomerController.getMe);
router.patch(
  "/me",
  customer,
  validateRequest(CustomerValidation.updateMeSchema),
  CustomerController.updateMe
);

// add / change the phone (needed after a Google / Facebook sign-up)
router.post(
  "/phone/send-otp",
  customer,
  otpLimiter,
  validateRequest(CustomerValidation.sendOtpSchema),
  CustomerController.sendPhoneOtp
);
router.post(
  "/phone/verify",
  customer,
  authLimiter,
  validateRequest(CustomerValidation.verifyPhoneSchema),
  CustomerController.verifyPhone
);

// Google / Facebook logins on my account
router.post(
  "/social/link",
  customer,
  validateRequest(CustomerValidation.socialLoginSchema),
  CustomerController.linkSocial
);
router.delete(
  "/social/:provider",
  customer,
  validateRequest(CustomerValidation.unlinkSocialSchema),
  CustomerController.unlinkSocial
);

router.get("/orders", customer, CustomerController.getMyOrders);
router.get("/orders/:id", customer, CustomerController.getMyOrder);

export const CustomerRoutes = router;
