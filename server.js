const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const userStore = require("./userStore");

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const __dirnameResolved = path.resolve();

// Caminhos dos arquivos de conhecimento
const JEITO_NETBOX_PATH = path.join(__dirnameResolved, "conhecimento", "jeito-netbox.txt");
const WIKI_PATH = path.join(__dirnameResolved, "conhecimento", "wiki.txt");

function carregarArquivoSegura(caminho) {
  try {
    return fs.readFileSync(caminho, "utf-8");
  } catch (err) {
    console.error("Erro ao carregar arquivo:", caminho, err.message);
    return "";
  }
}

let JEITO_NETBOX_TEXTO = carregarArquivoSegura(JEITO_NETBOX_PATH);
let WIKI_TEXTO = carregarArquivoSegura(WIKI_PATH);

/**
 * Busca trechos relevantes na wiki de forma simples:
 * - Quebra o texto em blocos separados por linhas em branco
 * - Conta quantos termos da mensagem aparecem em cada bloco
 */
function buscarTrechosWikiSimples(mensagemCliente, limite = 5) {
  if (!WIKI_TEXTO) return "";

  const termos = mensagemCliente
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length > 3);

  const blocos = WIKI_TEXTO.split(/\n{2,}/); // separa por linhas em branco
  const scored = blocos
    .map((bloco) => {
      const textoLower = bloco.toLowerCase();
      let score = 0;
      for (const termo of termos) {
        if (textoLower.includes(termo)) score++;
      }
      return { bloco: bloco.trim(), score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limite)
    .map((item) => item.bloco);

  if (scored.length === 0) return "";

  return scored.join("\n\n---\n\n");
}

/**
 * Chama a API da OpenAI (Responses API)
 */
async function chamarOpenAI({ mensagemCliente, trechosWiki }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY não configurada no .env");
  }

  const systemPrompt = `
Você é o Copiloto de Atendimento da Netbox.
Você deve seguir estritamente:
1) O documento "Jeito Netbox de Atender" (boas práticas de atendimento).
2) Os trechos relevantes da wiki Netbox fornecidos.
3) A mensagem do cliente.

Objetivos:
- Responder SEMPRE em português do Brasil.
- Manter o Jeito Netbox: claro, empático, amigável, resolutivo.
- Não inventar políticas, valores, prazos ou informações que não estejam no material recebido.
- Quando algo não estiver claramente definido, explique isso com honestidade e ofereça um próximo passo (verificar, encaminhar, retornar depois).
  `.trim();

  const userPrompt = `
JEITO NETBOX DE ATENDER:
---
${JEITO_NETBOX_TEXTO}
---

TRECHOS RELEVANTES DA WIKI NETBOX:
---
${trechosWiki || "Nenhum trecho relevante encontrado. Use apenas o Jeito Netbox de Atender."}
---

MENSAGEM DO CLIENTE:
---
${mensagemCliente}
---

TAREFA:
Com base apenas nas informações acima, escreva uma resposta pronta para o atendente enviar ao cliente.
- Seja educado, objetivo e empático.
- Use linguagem simples, seguindo o Jeito Netbox de Atender.
- Indique próximos passos de forma clara (o que será feito agora, o que o cliente pode esperar).
  `.trim();

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: "gpt-4.1-mini",
      input: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ],
      max_output_tokens: 400,
      temperature: 0.4,
      store: false
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Erro da API OpenAI (${response.status}): ${errorText}`);
  }

  const data = await response.json();

  if (typeof data.output_text === "string" && data.output_text.trim().length > 0) {
    return data.output_text.trim();
  }

  if (Array.isArray(data.output) &&
      data.output[0] &&
      Array.isArray(data.output[0].content) &&
      data.output[0].content[0] &&
      typeof data.output[0].content[0].text === "string") {
    return data.output[0].content[0].text.trim();
  }

  console.warn("Formato inesperado na resposta da OpenAI:", data);
  return "Não foi possível gerar uma resposta válida. Tente novamente em instantes.";
}

/**
 * Middleware para validar JWT de sessão (login)
 */
function validarJWT(req, res, next) {
  const jwtSecret = process.env.COPILOTO_JWT_SECRET;
  if (!jwtSecret) {
    console.error("COPILOTO_JWT_SECRET não configurado no .env");
    return res.status(500).json({ error: "Configuração de servidor ausente" });
  }

  const authHeader = req.header("Authorization") || "";
  const [tipo, token] = authHeader.split(" ");

  if (tipo !== "Bearer" || !token) {
    return res.status(401).json({ error: "Token não fornecido" });
  }

  jwt.verify(token, jwtSecret, (err, payload) => {
    if (err) {
      console.error("Erro ao validar JWT:", err.message);
      return res.status(401).json({ error: "Token inválido ou expirado" });
    }

    req.user = payload; // { sub, name, iat, exp }
    next();
  });
}

function validarAdmin(req, res, next) {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({ error: "Acesso restrito a administradores" });
  }
  next();
}

/**
 * Rota de login: devolve um JWT se e-mail/senha estiverem corretos.
 */
app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({ error: "email e password são obrigatórios" });
    }

    const user = userStore.getUserByEmail(email);

    if (!user || user.isActive === false) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }

    const ok = await bcrypt.compare(String(password), user.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: "Credenciais inválidas" });
    }

    const jwtSecret = process.env.COPILOTO_JWT_SECRET;
    if (!jwtSecret) {
      console.error("COPILOTO_JWT_SECRET não configurado no .env");
      return res.status(500).json({ error: "Configuração de servidor ausente" });
    }

    const token = jwt.sign(
      {
        sub: user.email,
        name: user.name,
        isAdmin: !!user.isAdmin
      },
      jwtSecret,
      { expiresIn: "8h" }
    );

    return res.json({
      token,
      name: user.name,
      email: user.email,
      isAdmin: !!user.isAdmin
    });
  } catch (err) {
    console.error("Erro na rota /api/login:", err);
    return res.status(500).json({ error: "Erro interno ao realizar login" });
  }
});


/**
 * Rota principal: /api/responder
 * Agora protegida por JWT (login obrigatório)
 */
app.post("/api/responder", validarJWT, async (req, res) => {
  try {
    const { mensagemCliente } = req.body || {};

    if (!mensagemCliente || typeof mensagemCliente !== "string") {
      return res.status(400).json({ error: "mensagemCliente é obrigatória" });
    }

    // Busca trechos relevantes na wiki
    const trechosWiki = buscarTrechosWikiSimples(mensagemCliente, 5);

    // Chama a OpenAI
    const resposta = await chamarOpenAI({ mensagemCliente, trechosWiki });

    return res.json({ resposta });
  } catch (err) {
    console.error("Erro na rota /api/responder:", err);
    return res.status(500).json({ error: "Erro interno ao gerar resposta" });
  }
});

// Lista todos os usuários (admin only)
app.get("/api/admin/users", validarJWT, validarAdmin, (req, res) => {
  try {
    const users = userStore.getAllUsers().map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      isAdmin: !!u.isAdmin,
      isActive: u.isActive !== false,
      createdAt: u.createdAt || null
    }));
    return res.json(users);
  } catch (err) {
    console.error("Erro em GET /api/admin/users:", err);
    return res.status(500).json({ error: "Erro ao listar usuários" });
  }
});

// Cria um novo usuário (admin only)
app.post("/api/admin/users", validarJWT, validarAdmin, async (req, res) => {
  try {
    const { name, email, password, isAdmin } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({ error: "name, email e password são obrigatórios" });
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    const id = "user-" + Date.now();

    const novo = userStore.createUser({
      id,
      name,
      email,
      passwordHash,
      isAdmin: !!isAdmin,
      isActive: true
    });

    return res.status(201).json({
      id: novo.id,
      name: novo.name,
      email: novo.email,
      isAdmin: !!novo.isAdmin,
      isActive: novo.isActive
    });
  } catch (err) {
    console.error("Erro em POST /api/admin/users:", err);
    if (String(err.message).includes("Já existe um usuário com este e-mail")) {
      return res.status(409).json({ error: "Já existe um usuário com este e-mail" });
    }
    return res.status(500).json({ error: "Erro ao criar usuário" });
  }
});

// Atualiza dados de um usuário (admin only)
app.put("/api/admin/users/:id", validarJWT, validarAdmin, (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, isAdmin, isActive } = req.body || {};

    const updates = {};
    if (name !== undefined) updates.name = name;
    if (email !== undefined) updates.email = email;
    if (isAdmin !== undefined) updates.isAdmin = !!isAdmin;
    if (isActive !== undefined) updates.isActive = !!isActive;

    const atualizado = userStore.updateUser(id, updates);

    return res.json({
      id: atualizado.id,
      name: atualizado.name,
      email: atualizado.email,
      isAdmin: !!atualizado.isAdmin,
      isActive: atualizado.isActive !== false
    });
  } catch (err) {
    console.error("Erro em PUT /api/admin/users/:id:", err);
    if (String(err.message).includes("Usuário não encontrado")) {
      return res.status(404).json({ error: "Usuário não encontrado" });
    }
    return res.status(500).json({ error: "Erro ao atualizar usuário" });
  }
});

// Redefine a senha de um usuário (admin only)
app.post("/api/admin/users/:id/reset-password", validarJWT, validarAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { password } = req.body || {};

    if (!password) {
      return res.status(400).json({ error: "password é obrigatório" });
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    const atualizado = userStore.updateUser(id, { passwordHash });

    return res.json({
      id: atualizado.id,
      name: atualizado.name,
      email: atualizado.email,
      isAdmin: !!atualizado.isAdmin,
      isActive: atualizado.isActive !== false
    });
  } catch (err) {
    console.error("Erro em POST /api/admin/users/:id/reset-password:", err);
    if (String(err.message).includes("Usuário não encontrado")) {
      return res.status(404).json({ error: "Usuário não encontrado" });
    }
    return res.status(500).json({ error: "Erro ao redefinir senha" });
  }
});


const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Copiloto Netbox backend rodando na porta ${port}`);
});

