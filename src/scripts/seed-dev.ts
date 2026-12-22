import { Types } from "mongoose";

import { connectDatabase, databaseState, disconnectDatabase } from "../config/db.js";
import { Studio } from "../models/index.js";

/**
 * Development seed: `npm run db:seed --workspace server`.
 *
 * Inserts a handful of listings so the homepage featured section and the
 * Explore filters have real MongoDB documents to render. Idempotent: each
 * listing is upserted by title. These are demo listings for local development,
 * not production content.
 */

const ownerId = new Types.ObjectId("000000000000000000000001");

const seedStudios = [
  {
    title: "Northlight Loft",
    category: "photography",
    hourlyRate: 85,
    securityDeposit: 200,
    maxCapacity: 30,
    location: {
      address: "12 Wythe Ave",
      city: "Brooklyn",
      country: "US",
      postalCode: "11211",
    },
    imageUrl: "/images/studio-northlight.jpg",
    gallery: ["/images/studio-northlight.jpg", "/images/about-studio.jpg", "/images/hero-studio.jpg"],
    amenities: ["Cyc wall", "Drive-in access", "Hair & makeup room"],
    overview:
      "A converted warehouse loft with north-facing glass, a curved cyc wall and polished concrete floors.",
  },
  {
    title: "Reverb Hall",
    category: "rehearsal",
    hourlyRate: 120,
    securityDeposit: 300,
    maxCapacity: 18,
    location: {
      address: "440 N Ave 64",
      city: "Los Angeles",
      country: "US",
      postalCode: "90042",
    },
    imageUrl: "/images/studio-reverb.jpg",
    gallery: ["/images/studio-reverb.jpg", "/images/studio-session.jpg"],
    amenities: ["Live room", "Isolation booth", "Analog console"],
    overview:
      "A wood-lined live room with an isolation booth and a maintained analog console for tracking and overdubs.",
  },
  {
    title: "Frame 24",
    category: "film",
    hourlyRate: 150,
    securityDeposit: 500,
    maxCapacity: 40,
    location: {
      address: "88 Brady St",
      city: "Atlanta",
      country: "US",
      postalCode: "30303",
    },
    imageUrl: "/images/studio-frame24.jpg",
    gallery: ["/images/studio-frame24.jpg", "/images/feature-cinema.jpg"],
    amenities: ["Blackout stage", "Lighting grid", "Screening room"],
    overview:
      "A true blackout stage with a lighting grid and a screening room, built for crew days that need space.",
  },
  {
    title: "Signal Farm",
    category: "audio",
    hourlyRate: 65,
    securityDeposit: 150,
    maxCapacity: 8,
    location: {
      address: "310 E 2nd St",
      city: "Austin",
      country: "US",
      postalCode: "78701",
    },
    imageUrl: "/images/studio-signal.jpg",
    gallery: ["/images/studio-signal.jpg"],
    amenities: ["Vocal booth", "Podcast mics", "Remote guest setup"],
    overview:
      "A quiet, treated room set up for podcasts, voice-over and remote interviews with a warm vocal chain.",
  },
  {
    title: "Paper Moon Workshop",
    category: "event",
    hourlyRate: 55,
    securityDeposit: 100,
    maxCapacity: 12,
    location: {
      address: "27 Grand St",
      city: "New York",
      country: "US",
      postalCode: "10013",
    },
    imageUrl: "/images/studio-papermoon.jpg",
    gallery: ["/images/studio-papermoon.jpg"],
    amenities: ["Moveable tables", "Projector", "Kitchenette"],
    overview:
      "A bright, flexible room for workshops, set builds and small talks with a projector and moveable seating.",
  },
  {
    title: "Analog Post Suite",
    category: "post-production",
    hourlyRate: 95,
    securityDeposit: 200,
    maxCapacity: 6,
    location: {
      address: "500 Mission St",
      city: "San Francisco",
      country: "US",
      postalCode: "94105",
    },
    imageUrl: "/images/studio-analog.jpg",
    gallery: ["/images/studio-analog.jpg"],
    amenities: ["Colour suite", "Edit bays", "Dolby monitoring"],
    overview:
      "A compact finishing suite for editing, colour and sound passes with calibrated monitoring.",
  },
];

async function main(): Promise<void> {
  await connectDatabase();
  if (databaseState() !== "connected") {
    throw new Error("Could not connect to MongoDB. Check MONGODB_URI.");
  }

  for (const studio of seedStudios) {
    await Studio.updateOne(
      { title: studio.title },
      {
        $set: {
          ...studio,
          ownerId,
          ownerEmail: "owner@studiospace.local",
          ownerName: "StudioSpace Demo Owner",
        },
        $setOnInsert: { rating: 0, totalReviews: 0 },
      },
      { upsert: true, runValidators: true },
    );
    console.log(`[seed] upserted "${studio.title}"`);
  }

  console.log(`[seed] ${seedStudios.length} listings ready in "${Studio.db.name}"`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase();
  });
