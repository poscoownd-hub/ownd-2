export function facilityReasonPolicy(field: string | null, status: string, reason: string): { required: boolean; value: string | undefined } {
  const required = field !== "status" || status !== "ACTIVE"
  return { required, value: required ? reason.trim() : undefined }
}
