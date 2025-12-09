const fs = require("fs");
const path = require("path");

const USERS_PATH = path.join(__dirname, "users.json");

function lerArquivo() {
  try {
    const raw = fs.readFileSync(USERS_PATH, "utf-8");
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data;
  } catch (err) {
    console.error("Erro ao ler users.json:", err.message);
    return [];
  }
}

function salvarArquivo(lista) {
  try {
    fs.writeFileSync(USERS_PATH, JSON.stringify(lista, null, 2), "utf-8");
  } catch (err) {
    console.error("Erro ao salvar users.json:", err.message);
  }
}

function getAllUsers() {
  return lerArquivo();
}

function getUserByEmail(email) {
  const all = lerArquivo();
  const emailNorm = String(email).toLowerCase();
  return all.find((u) => String(u.email).toLowerCase() === emailNorm) || null;
}

function getUserById(id) {
  const all = lerArquivo();
  return all.find((u) => u.id === id) || null;
}

function createUser({ id, name, email, passwordHash, isAdmin = false, isActive = true }) {
  const all = lerArquivo();
  const exists = all.find((u) => String(u.email).toLowerCase() === String(email).toLowerCase());
  if (exists) {
    throw new Error("Já existe um usuário com este e-mail");
  }

  const novo = {
    id,
    name,
    email,
    passwordHash,
    isAdmin,
    isActive,
    createdAt: new Date().toISOString()
  };

  all.push(novo);
  salvarArquivo(all);
  return novo;
}

function updateUser(id, updates) {
  const all = lerArquivo();
  const idx = all.findIndex((u) => u.id === id);
  if (idx === -1) throw new Error("Usuário não encontrado");

  const atual = all[idx];
  const atualizado = {
    ...atual,
    ...updates
  };

  all[idx] = atualizado;
  salvarArquivo(all);
  return atualizado;
}

module.exports = {
  getAllUsers,
  getUserByEmail,
  getUserById,
  createUser,
  updateUser
};
