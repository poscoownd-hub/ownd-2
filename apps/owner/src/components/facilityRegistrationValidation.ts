export function facilityRegistrationMessage(
  step: 1 | 2 | 3,
  attemptedStep: 1 | 2 | null,
  step1Complete: boolean,
  step2Complete: boolean,
): string | null {
  const complete = step === 1 ? step1Complete : step === 2 ? step2Complete : true
  return attemptedStep === step && !complete ? "필수 항목을 전부 작성해주세요." : null
}
