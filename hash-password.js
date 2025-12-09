const bcrypt = require("bcryptjs");

const senha = process.argv[2];

if (!senha) {
  console.error("Uso: node hash-password.js SUA_SENHA");
  process.exit(1);
}

(async () => {
  try {
    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(senha, salt);
    console.log("Senha:", senha);
    console.log("Hash bcrypt:");
    console.log(hash);
    process.exit(0);
  } catch (err) {
    console.error("Erro ao gerar hash:", err);
    process.exit(1);
  }
})();
