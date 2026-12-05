// Remove dados pessoais de um aviso da Kiwify antes de registrar no log.
const PESSOAIS = new Set([
  "email", "cpf", "cnpj", "document", "phone", "phone_number", "full_name", "name",
  "address", "street", "number", "complement", "neighborhood", "zipcode", "zip_code",
  "city", "state", "ip", "customer_ip", "birthdate", "date_of_birth",
]);

export function sanitizar(valor) {
  if (Array.isArray(valor)) return valor.map(sanitizar);
  if (valor && typeof valor === "object") {
    const limpo = {};
    for (const [chave, v] of Object.entries(valor)) {
      if (PESSOAIS.has(chave.toLowerCase())) continue;
      limpo[chave] = sanitizar(v);
    }
    return limpo;
  }
  return valor;
}
