// Deve ser o PRIMEIRO import dos testes que exercitam attend(): garante
// store de fluxo em memória (sem journal em disco) antes de attend.ts
// inicializar o singleton.
process.env.WA_AKG_TEST_MODE = "true";
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-auth-secret";
