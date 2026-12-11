// Preparo dos testes (bunfig.toml): softup.ts lê as chaves da SoftUp ao carregar, e os testes não chamam a API.
// Sem CREDENCIAIS definido, cria uma pasta temporária com uma chave fictícia para o módulo carregar.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.CREDENCIAIS) {
  const pasta = mkdtempSync(join(tmpdir(), "devolucoes-teste-"));
  writeFileSync(join(pasta, "Soft-Keys.txt"), "CHAVE_A=chave-ficticia\n");
  process.env.CREDENCIAIS = pasta;
  process.env.SOFTUP_MCP_ENV ??= join(pasta, "sem-env");
}
