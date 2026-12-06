// Keep small gains and fees visible when a whole portfolio starts at $1.
function displayMoney(value) {
  if (value !== 0 && Math.abs(value) < 0.01) {
    return (
      (value * 100).toLocaleString("en-US", { maximumSignificantDigits: 4 }) +
      "¢"
    );
  }
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(value) < 10 ? 4 : 2,
  });
}
