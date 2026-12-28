# OMES Logistics

Aplicação para preencher PDFs em lote, gerir inventário e eventos e preparar o envio assistido de documentos para grupos de WhatsApp.

## Aplicação web

A versão web tem um servidor Node.js e uma palavra-passe partilhada para proteger os dados. Todos os utilizadores autenticados veem o mesmo inventário, eventos, documentos e definições; não existem contas individuais.

Requer Node.js 20 ou superior.

```sh
npm install
SITE_PASSWORD='uma-palavra-passe-longa-e-unica' npm run web
```

Abre `http://localhost:3000`. A palavra-passe tem de ter pelo menos 12 caracteres. Os dados e ficheiros carregados ficam em `data/`; define `DATA_DIR` para escolher outro diretório persistente. Os ficheiros carregados estão limitados a 25 MB. A importação suporta CSV e Excel `.xlsx`; o formato legado `.xls` não é suportado.

### Alojamento público

Constrói a imagem Docker deste repositório e configura estas variáveis no serviço de alojamento:

- `SITE_PASSWORD`: palavra-passe longa, privada e com pelo menos 12 caracteres.
- `NODE_ENV=production`: ativa cookies `Secure`; o site deve estar atrás de HTTPS.
- `DATA_DIR=/var/data`: diretório num volume persistente para inventário, eventos, modelos e PDFs (valor predefinido na imagem Docker).
- `ANTHROPIC_API_KEY` (opcional): chave guardada no servidor para ativar o assistente.
- `ANTHROPIC_MODEL` (opcional): modelo Claude predefinido.

O armazenamento persistente é obrigatório: sem um volume, dados e ficheiros podem perder-se quando o serviço reiniciar ou for atualizado. O acesso é protegido por uma palavra-passe comum — partilha-a apenas com pessoas autorizadas. A chave Anthropic não é enviada ao navegador. O assistente web dá sugestões; não altera os dados.

## Aplicação desktop

A aplicação Electron continua disponível:

```sh
npm install
npm start
```

Para criar instaladores para Windows/macOS:

```sh
npm run dist
```

## Funcionalidades

- **Documentos:** modelos PDF preenchíveis, importação CSV/Excel (.xlsx), mapeamento e geração de PDFs em lote.
- **Inventário:** tabela editável com importação CSV/Excel (.xlsx) e exportação CSV.
- **Eventos:** calendário mensal editável.
- **Exportação WhatsApp:** fila assistida; o envio de mensagens continua manual.
- **Assistente IA:** na aplicação desktop pode executar alterações após confirmação; na web fornece sugestões sem alterar dados.

Na versão web, os PDFs gerados podem ser descarregados pelo navegador. A cópia de ficheiros para o WhatsApp Desktop continua disponível apenas na aplicação desktop.
