import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import { vi, beforeEach, it, expect } from "vitest";
import PageReview from "./page";
const drag = vi.hoisted(() => ({ onEnd: null }));
const auth = vi.hoisted(() => ({ session: null }));
const push = vi.hoisted(() => vi.fn());
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    DndContext: ({ children, onDragEnd }) => {
      drag.onEnd = onDragEnd;
      return children;
    },
  };
});
import {
  approvePage,
  getPageById,
  getBubblesForPage,
  getMetadataSuggestions,
  rejectPage,
  reorderBubbles,
} from "@/lib/api";
vi.mock("next/navigation", () => ({
  useParams: () => ({ pageId: "42" }),
  useRouter: () => ({ push }),
}));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/context/MangaContext", () => ({
  useManga: () => ({ mangaSlug: "one-piece", currentManga: { titre: "One Piece" } }),
}));
vi.mock("@/lib/api", () => ({
  getPageById: vi.fn(),
  getBubblesForPage: vi.fn(),
  reorderBubbles: vi.fn(),
  approvePage: vi.fn(),
  rejectPage: vi.fn(),
  rejectBubble: vi.fn(),
  savePageDescription: vi.fn(),
  getMetadataSuggestions: vi.fn(),
}));
vi.mock("@/lib/geminiClient", () => ({ generatePageDescription: vi.fn() }));
vi.mock("@/components/moderation/ReviewPageImage", () => ({
  default: () => <div>Image originale</div>,
}));
vi.mock("@/components/ValidationForm", () => ({ default: () => null }));
vi.mock("@/components/AiAccessDialog", () => ({ default: () => null }));
import { toast } from "sonner";
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
beforeEach(() => {
  vi.clearAllMocks();
  auth.session = { access_token: "token", user: { id: "modo" } };
  getMetadataSuggestions.mockResolvedValue({
    data: { arcs: [], characters: [] },
  });
  getPageById.mockResolvedValue({
    data: {
      id: 42,
      numero_page: 7,
      statut: "pending_review",
      url_image: "/page.png",
    },
  });
  getBubblesForPage.mockResolvedValue({
    data: [
      { id: 12, order: 2, texte_propose: "Deuxième", statut: "Proposé" },
      { id: 11, order: 1, texte_propose: "Première", statut: "Validé" },
    ],
  });
  reorderBubbles.mockResolvedValue({ data: {} });
});
it("finishes loading after successful requests and displays reading order", async () => {
  render(<PageReview />);
  expect(await screen.findByText("Première")).toBeInTheDocument();
  expect(screen.queryByText("Chargement de la page…")).not.toBeInTheDocument();
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Première");
});
it("persists the complete contiguous order and disables page validation during saving", async () => {
  let finish;
  reorderBubbles.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<PageReview />);
  await screen.findByRole("button", { name: "Déplacer la bulle 1" });
  act(() => {
    drag.onEnd({ active: { id: 11 }, over: { id: 12 } });
  });
  expect(reorderBubbles).toHaveBeenCalledWith("42", [
    { id: 12, order: 1 },
    { id: 11, order: 2 },
  ]);
  expect(
    screen.getByRole("button", { name: "Valider la page" }),
  ).toBeDisabled();
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Deuxième");
  finish({});
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Valider la page" }),
    ).toBeEnabled(),
  );
});
it("restores the previous order when saving fails", async () => {
  reorderBubbles.mockRejectedValue(new Error("network"));
  render(<PageReview />);
  await screen.findByRole("button", { name: "Déplacer la bulle 1" });
  act(() => {
    drag.onEnd({ active: { id: 11 }, over: { id: 12 } });
  });
  await waitFor(() =>
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Première"),
  );
});
it("offers a retry after a load failure", async () => {
  getPageById.mockRejectedValueOnce(new Error("network"));
  render(<PageReview />);
  fireEvent.click(await screen.findByRole("button", { name: "Réessayer" }));
  expect(await screen.findByText("Première")).toBeInTheDocument();
});
it("supports textless pages", async () => {
  getBubblesForPage.mockResolvedValue({ data: [] });
  render(<PageReview />);
  expect(
    await screen.findByText("Aucune bulle sur cette page."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Valider la page" })).toBeEnabled();
});

it("does not save cancelled or stationary drops", async () => {
  render(<PageReview />);
  await screen.findByRole("button", { name: "Déplacer la bulle 1" });
  await act(async () => {
    await drag.onEnd({ active: { id: 11 }, over: null });
  });
  await act(async () => {
    await drag.onEnd({ active: { id: 11 }, over: { id: 11 } });
  });
  expect(reorderBubbles).not.toHaveBeenCalled();
});
it("locks dragging after a page has left review", async () => {
  getPageById.mockResolvedValue({
    data: {
      id: 42,
      numero_page: 7,
      statut: "completed",
      url_image: "/page.png",
    },
  });
  render(<PageReview />);
  expect(
    await screen.findByRole("button", { name: "Déplacer la bulle 1" }),
  ).toBeDisabled();
  await act(async () => {
    await drag.onEnd({ active: { id: 11 }, over: { id: 12 } });
  });
  expect(reorderBubbles).not.toHaveBeenCalled();
});

it("keeps the description being typed when the token is renewed", async () => {
  const { rerender } = render(<PageReview />);
  fireEvent.click(await screen.findByRole("button", { name: "Description" }));
  fireEvent.change(screen.getByLabelText("Contenu de la scène"), {
    target: { value: "Luffy arrive" },
  });
  auth.session = { access_token: "renewed", user: { id: "modo" } };
  rerender(<PageReview />);
  await act(async () => {});
  expect(screen.getByLabelText("Contenu de la scène")).toHaveValue(
    "Luffy arrive",
  );
  expect(getPageById).toHaveBeenCalledOnce();
});

it("announces how many bubbles a page approval publishes, then reports the result", async () => {
  approvePage.mockResolvedValue({ data: { publishedBubbles: 1 } });
  render(<PageReview />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Valider la page" }),
  );
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "Sa bulle en attente sera publiée en même temps.",
  );
  expect(approvePage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Valider et publier" }));
  await waitFor(() =>
    expect(push).toHaveBeenCalledWith("/one-piece/moderation?view=pages"),
  );
  expect(toast.success).toHaveBeenCalledWith(
    "Page validée, 1 bulle(s) publiée(s).",
  );
});

it("stays on the page with the server reason when an approval is partial", async () => {
  approvePage.mockRejectedValue({
    response: { data: { error: "1 bulle n’a pas pu être validée." } },
  });
  render(<PageReview />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Valider la page" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Valider et publier" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "1 bulle n’a pas pu être validée.",
  );
  expect(push).not.toHaveBeenCalled();
  expect(getBubblesForPage).toHaveBeenCalledTimes(2);
});

it("keeps the refusal reason when the server fails", async () => {
  rejectPage.mockRejectedValue(new Error("network"));
  render(<PageReview />);
  fireEvent.click(await screen.findByRole("button", { name: "Refuser" }));
  fireEvent.change(screen.getByLabelText("Votre commentaire"), {
    target: { value: "Il manque une bulle" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirmer le refus" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Votre commentaire est conservé",
  );
  expect(screen.getByLabelText("Votre commentaire")).toHaveValue(
    "Il manque une bulle",
  );
  expect(push).not.toHaveBeenCalled();
});
