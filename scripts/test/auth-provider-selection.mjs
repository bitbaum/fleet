/** Keep the mock broker's full list, but test the providers a product actually offers. */
export function providerSelection(providers, rawHidden = "") {
  const hidden = new Set(
    rawHidden
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  return {
    visible: providers.filter((name) => !hidden.has(name.toLowerCase())),
    hidden: providers.filter((name) => hidden.has(name.toLowerCase())),
  };
}
