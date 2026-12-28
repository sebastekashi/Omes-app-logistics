# Envio de Documentos (desktop)

Preenche PDFs em lote a partir de uma folha de dados e prepara o **envio assistido** para grupos de WhatsApp.
Dados só no dispositivo (pasta de dados da app). Requer Node.js 20+.

## Arrancar
    npm install
    npm start

## Instalador (Windows .exe / macOS .dmg)
    npm run dist

## Menus
- **Documentos:** modelos PDF, dados (CSV/Excel, inventário ou eventos), mapeamento e geração (editáveis por defeito).
- **Inventário:** tabela editável (nome, categoria, qtd, unidade, local, estado, notas) com importação/exportação CSV.
- **Eventos:** calendário mensal editável.
- **Exportação WhatsApp:** fila de envio assistido.
- **Assistente IA:** gere inventário, eventos, mapeamento e geração (com confirmação).

## Utilização
1. **Definições:** pasta de saída, coluna do grupo (por defeito `grupo`), chave API e identificador do modelo Claude.
2. **Modelos:** adiciona um PDF com campos de formulário.
3. **Dados e mapeamento:** importa CSV/Excel, mapeia colunas -> campos e gera os documentos.
4. **Fila de envio:** por grupo: «1 Ficheiro» (copia o PDF), cola no WhatsApp Desktop; «2 Legenda»; envia e marca ✓.
5. **Assistente IA:** pede-lhe para mapear, definir legendas e gerar o lote. Pede confirmação antes de cada alteração.

## Notas
- O WhatsApp não é automatizado: o envio é sempre manual (evita violar os termos do serviço).
- Copiar ficheiro para a área de transferência funciona em Windows (PowerShell) e macOS (osascript). Noutros sistemas usa «Mostrar».
- A chave API fica cifrada com o cofre do sistema (Electron safeStorage).
- O assistente só vê nomes de colunas, salvo se ativares a partilha de amostras nas Definições.
