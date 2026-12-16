export const success = (
  res,
  data = null,
  message = "OK",
  code = 200,
  pagination = null,
) => {
  const body = { success: true, message, data };
  if (pagination) body.pagination = pagination;
  return res.status(code).json(body);
};

export const bad = (
  res,
  message = "Bad Request",
  code = 400,
  details = null,
) => {
  const body = { success: false, message };
  if (details) body.details = details;
  return res.status(code).json(body);
};

export const webhookAck = (res) => res.status(200).json({ success: true });

export const webhookError = (res, code = 500) =>
  res.status(code).json({
    success: false,
    message: "Internal server error",
  });

/** A downloadable file such as a CSV export. */
export const attachment = (res, body, { filename, contentType }) => {
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  return res.status(200).send(body);
};
