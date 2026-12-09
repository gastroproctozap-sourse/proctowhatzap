const INFO_MARKER =
  /\b(preparo|preparos|jejum|valor|preco|preço|custa|custam|convenio|convênio|medico|médico|medicos|médicos|endereco|endereço|telefone|funcionamento|especialidade|aceita|aceitam|atende|atendem|cobre|cobertura|duvida|dúvida|resultado|resultados|laudo|atestado|exame de|informa[cç]\w*|ph[\s-]?metria|ph[\s-]?impedancia|manometria|colonoscopia|endoscopia|ultrassonografia|ultrassom|tomografia|raio-?x|holter|mapa)\b/i;
console.log("marker:", INFO_MARKER.test("Gostaria de informações sobre o Dr. Acácio"));
console.log("marker2:", INFO_MARKER.test("informações"));
import { isInformationalIntent } from "../../src/lib/clinic/conversation-style";
console.log("fn:", isInformationalIntent("Gostaria de informações sobre o Dr. Acácio"));
