export type Message = {
  audience: "Customer" | "Internal note";
  author: string;
  body: string;
};
export type Ticket = {
  id: string;
  reference?: string;
  subject: string;
  contact: string;
  team: string;
  messages: Message[];
};

function ticket(
  id: string,
  subject: string,
  contact: string,
  team: string,
  body: string,
): Ticket {
  return {
    id,
    subject,
    contact,
    team,
    messages: [{ audience: "Customer", author: contact, body }],
  };
}

export const previewTickets = [
  ticket(
    "1042",
    "Where is my replacement order?",
    "Maya Brooks",
    "Fulfillment",
    "My replacement shipped on Tuesday. Can you check when it will arrive?",
  ),
  ticket(
    "1041",
    "Access to the reporting dashboard",
    "Daniel Kim",
    "IT support",
    "Could you help me get access to the reporting dashboard?",
  ),
  ticket(
    "1040",
    "Missing booking confirmation",
    "Ada Obi",
    "Bookings",
    "My booking is confirmed in the app. Could you resend the confirmation?",
  ),
];
