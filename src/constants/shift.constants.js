export function canonicalStaffPosition(staff) {
  if (staff?.isAdmin) return "ADMIN";
  if (staff?.position === "RECEPTION") return "RECEPTIONIST";
  return staff?.position || null;
}

export function internalStaffPosition(position) {
  if (position === "RECEPTIONIST") return "RECEPTION";
  return position;
}
