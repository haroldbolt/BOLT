/** Round cumulative targets so every peso is allocated exactly once, even with many legs. */
export function allocateCashCOP(total: number, subtotals: number[]) {
  const subtotal = subtotals.reduce((sum,n)=>sum+n,0);
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(subtotal) || subtotal <= 0 ||
      subtotals.some(n=>!Number.isSafeInteger(n) || n < 0)) throw Error('Distribución de efectivo inválida.');
  let cumulative = 0, allocated = 0;
  return subtotals.map(n=>{
    cumulative += n;
    const target = Number((BigInt(total)*BigInt(cumulative) + BigInt(Math.floor(subtotal/2))) / BigInt(subtotal));
    const share = target - allocated;
    allocated = target;
    return share;
  });
}
