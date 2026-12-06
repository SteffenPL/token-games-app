// Shift a decimal USD amount by one place for the fee, then two more for cents.
// Keep the preview exact even when a fee is less than a cent.
function shiftAmount(amount, places, minPlaces = 0) {
  const [whole, fraction = ""] = amount.split(".");
  const digits = fraction.padEnd(places, "0");
  const left = ((whole || "0") + digits.slice(0, places)).replace(
    /^0+(?=\d)/,
    "",
  );
  const right = digits.slice(places).replace(/0+$/, "").padEnd(minPlaces, "0");
  return right ? left + "." + right : left;
}
function previewFee() {
  const input = document.getElementById("costUSD");
  const raw = input.value.trim() || "0";
  const valid = /^(?:[0-9]{1,12}(?:\.[0-9]{0,12})?|\.[0-9]{1,12})$/.test(raw);
  const error = "Enter a nonnegative USD amount with up to 12 decimal places.";
  input.setCustomValidity(valid ? "" : error);
  const output = document.getElementById("feePreview");
  output.textContent = valid
    ? "Game fee (10×): $" +
      shiftAmount(raw, 1, 2) +
      " (" +
      shiftAmount(raw, 3) +
      "¢)"
    : error;
}
document.getElementById("costUSD").addEventListener("input", previewFee);
previewFee();
