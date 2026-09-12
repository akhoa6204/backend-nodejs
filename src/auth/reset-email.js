import {
  mailer,
  mailFrontendOrigin,
  mailSenderUser,
} from "../integrations/mail/client.js";

export async function sendResetPasswordEmail({
  to,
  token,
  fullName,
  locale = "VI",
  transport = mailer,
}) {
  const resetUrl = `${mailFrontendOrigin}/reset-password?token=${token}`;
  const displayName = fullName?.trim() || "bạn";
  const copy = locale === "EN"
    ? {
        title: "Reset your password",
        greeting: `Hello ${displayName},`,
        intro: "We received a request to reset your Diamond Sea account password.",
        instruction: "Use the button below to create a new password:",
        button: "Reset password",
        expiry: "For security, this link expires in 15 minutes.",
        ignore: "If you did not request this change, you can ignore this email.",
        subject: "Reset your Diamond Sea account password",
      }
    : {
        title: "Đặt lại mật khẩu",
        greeting: `Chào ${displayName},`,
        intro: "Chúng tôi nhận được yêu cầu đặt lại mật khẩu tài khoản Diamond Sea của bạn.",
        instruction: "Vui lòng nhấn vào nút bên dưới để tạo mật khẩu mới:",
        button: "Đặt lại mật khẩu",
        expiry: "Vì lý do bảo mật, liên kết này sẽ hết hạn trong 15 phút.",
        ignore: "Nếu bạn không yêu cầu thay đổi mật khẩu, vui lòng bỏ qua email này.",
        subject: "Đặt lại mật khẩu tài khoản Diamond Sea",
      };

  const html = `
  <div style="background-color:#f5f5f5;padding:24px 0;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
    <div style="max-width:520px;margin:0 auto;background-color:#ffffff;border-radius:16px;box-shadow:0 4px 16px rgba(0,0,0,0.06);overflow:hidden;">
      <div style="padding:24px 32px 8px 32px;text-align:center;">
        <div style="font-size:24px;font-weight:700;color:#2E90FA;margin-bottom:4px;">Diamond Sea</div>
        <div style="font-size:18px;font-weight:600;color:#333;">${copy.title}</div>
      </div>
      <div style="padding:8px 32px 24px 32px;font-size:14px;color:#333;line-height:1.6;">
        <p style="margin:0 0 8px 0;">${copy.greeting}</p>
        <p style="margin:0 0 8px 0;">${copy.intro}</p>
        <p style="margin:0 0 24px 0;">${copy.instruction}</p>
        <a href="${resetUrl}" target="_blank" style="display:block;text-align:center;background-color:#2E90FA;color:#ffffff !important;text-decoration:none;padding:12px 16px;border-radius:8px;font-weight:600;font-size:15px;margin-bottom:24px;">${copy.button}</a>
        <p style="margin:0 0 4px 0;font-size:12px;color:#666;">${copy.expiry}</p>
        <p style="margin:0 0 4px 0;font-size:12px;color:#666;">${copy.ignore}</p>
        <p style="margin:0 0 16px 0;font-size:12px;color:#666;">Nếu bạn cần hỗ trợ thêm, hãy liên hệ đội ngũ hỗ trợ của chúng tôi.</p>
        <p style="margin:0;font-size:12px;color:#777;">Trân trọng,<br/><strong>Đội ngũ hỗ trợ Diamond Sea</strong></p>
      </div>
    </div>
  </div>`;

  await transport.sendMail({
    from: `"Skyline Hotel" <${mailSenderUser}>`,
    to,
    subject: copy.subject,
    html,
  });
}
