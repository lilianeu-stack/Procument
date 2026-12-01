export const PHONE_MAX_DIGITS = 10;

// Phone fields accept digits only and stop at 10 characters. An eleventh
// digit cannot be entered until one is removed, including pasted values.
export function limitPhoneInput(value) {
  return String(value ?? '')
    .replace(/\D/g, '')
    .slice(0, PHONE_MAX_DIGITS);
}

export const phoneInputProps = {
  type: 'tel',
  inputMode: 'numeric',
  maxLength: PHONE_MAX_DIGITS,
  pattern: '[0-9]{0,10}'
};
