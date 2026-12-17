import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { prisma } from "../src/config/prisma.js";

export const SEED_ACCOUNTS = Object.freeze([
  {
    fullName: "System Admin",
    email: "admin@diamondsea.hotel.com",
    password: "admin",
    role: "ADMIN",
    position: "MANAGER",
    isAdmin: true,
  },
  {
    fullName: "Manager 1",
    email: "manager1@diamondsea.hotel.com",
    password: "123456",
    role: "MANAGER",
    position: "MANAGER",
  },
  {
    fullName: "Manager 2",
    email: "manager2@diamondsea.hotel.com",
    password: "123456",
    role: "MANAGER",
    position: "MANAGER",
  },
  {
    fullName: "Housekeeping Staff 1",
    email: "housekeeping@diamondsea.hotel.com",
    password: "123456",
    role: "HOUSEKEEPING",
    position: "HOUSEKEEPING",
  },
  {
    fullName: "Housekeeping Staff 2",
    email: "housekeeping2@diamondsea.hotel.com",
    password: "123456",
    role: "HOUSEKEEPING",
    position: "HOUSEKEEPING",
  },
  {
    fullName: "Housekeeping Staff 3",
    email: "housekeeping3@diamondsea.hotel.com",
    password: "123456",
    role: "HOUSEKEEPING",
    position: "HOUSEKEEPING",
  },
  {
    fullName: "Receptionist Staff 1",
    email: "reception@diamondsea.hotel.com",
    password: "123456",
    role: "RECEPTIONIST",
    position: "RECEPTION",
  },
  {
    fullName: "Receptionist Staff 2",
    email: "reception2@diamondsea.hotel.com",
    password: "123456",
    role: "RECEPTIONIST",
    position: "RECEPTION",
  },
  {
    fullName: "Receptionist Staff 3",
    email: "reception3@diamondsea.hotel.com",
    password: "123456",
    role: "RECEPTIONIST",
    position: "RECEPTION",
  },
  {
    fullName: "Customer User 1",
    email: "user@diamondsea.hotel.com",
    password: "123456",
    role: "USER",
  },
  {
    fullName: "Customer User 2",
    email: "user2@diamondsea.hotel.com",
    password: "123456",
    role: "USER",
  },
  {
    fullName: "Customer User 3",
    email: "user3@diamondsea.hotel.com",
    password: "123456",
    role: "USER",
  },
]);

export const SEED_AMENITIES = Object.freeze(
  [
    ["WIFI", "Wifi"],
    ["TV", "TV"],
    ["AIR_CONDITIONER", "Air Conditioner"],
    ["BATHTUB", "Bathtub"],
    ["MINI_BAR", "Mini Bar"],
    ["BALCONY", "Balcony"],
    ["HAIR_DRYER", "Hair Dryer"],
    ["SAFE_BOX", "Safe Box"],
    ["COFFEE_MACHINE", "Coffee Machine"],
    ["OCEAN_VIEW", "Ocean View"],
    ["WORK_DESK", "Work Desk"],
    ["WARDROBE", "Wardrobe"],
    ["KETTLE", "Kettle"],
    ["SMART_TV", "Smart TV"],
    ["NETFLIX", "Netflix"],
    ["SOFA", "Sofa"],
    ["DINING_TABLE", "Dining Table"],
    ["SHOWER", "Shower"],
    ["SLIPPERS", "Slippers"],
    ["BATHROBE", "Bathrobe"],
  ].map(([code, label]) => ({ code, label })),
);

export const SEED_ROOM_TYPES = Object.freeze([
  {
    name: "STANDARD",
    description: "Standard room",
    capacity: 2,
    basePrice: "300000.00",
    amenityCount: 5,
    rooms: ["A101", "A102", "A103"],
  },
  {
    name: "SUPERIOR",
    description: "Superior room",
    capacity: 2,
    basePrice: "450000.00",
    amenityCount: 8,
    rooms: ["B201", "B202", "B203"],
  },
  {
    name: "DELUXE",
    description: "Deluxe room",
    capacity: 3,
    basePrice: "750000.00",
    amenityCount: 10,
    rooms: ["C301", "C302", "C303"],
  },
  {
    name: "PREMIUM",
    description: "Premium room",
    capacity: 4,
    basePrice: "1000000.00",
    amenityCount: 13,
    rooms: ["D401", "D402", "D403"],
  },
  {
    name: "EXECUTIVE",
    description: "Executive room",
    capacity: 4,
    basePrice: "1250000.00",
    amenityCount: 16,
    rooms: ["E501", "E502", "E503"],
  },
  {
    name: "PRESIDENTIAL",
    description: "Presidential suite",
    capacity: 6,
    basePrice: "1500000.00",
    amenityCount: 20,
    rooms: ["F601", "F602", "F603"],
  },
]);

export const SEED_SERVICES = Object.freeze(
  [
    ["Laundry", "Laundry and ironing service", "SERVICE", "12000.00"],
    ["Breakfast Buffet", "Daily breakfast buffet", "SERVICE", "150000.00"],
    ["Spa", "Relaxing spa service", "SERVICE", "500000.00"],
    ["Gym", "Fitness center access", "SERVICE", "100000.00"],
    ["Room Cleaning", "Daily room cleaning", "SERVICE", "80000.00"],
    ["Airport Shuttle", "Airport transport service", "SERVICE", "250000.00"],
    ["Dinner Buffet", "International dinner buffet", "SERVICE", "350000.00"],
    ["Motorbike Rental", "Motorbike rental service", "SERVICE", "200000.00"],
    ["Swimming Pool", "Swimming pool access", "SERVICE", "50000.00"],
    [
      "Baby Sitting",
      "Professional baby sitting service",
      "SERVICE",
      "300000.00",
    ],
    ["Late Checkout", "Checkout after standard time", "EXTRA_FEE", "200000.00"],
    ["Early Checkin", "Checkin before standard time", "EXTRA_FEE", "200000.00"],
    ["Pet Fee", "Additional pet fee", "EXTRA_FEE", "150000.00"],
    ["Smoking Fee", "Smoking penalty fee", "EXTRA_FEE", "500000.00"],
    ["Extra Bed", "Additional bed fee", "EXTRA_FEE", "250000.00"],
    ["Nước suối minibar", "Chai 500 ml trong minibar", "MINIBAR", "25000.00"],
    ["Coca-Cola minibar", "Lon 330 ml trong minibar", "MINIBAR", "35000.00"],
    ["Bia Tiger minibar", "Lon 330 ml trong minibar", "MINIBAR", "45000.00"],
    ["Snack minibar", "Gói snack khoai tây", "MINIBAR", "40000.00"],
    ["Damage Fee", "Room damage compensation", "COMPENSATION", "1000000.00"],
    ["Lost Key", "Lost room key fee", "COMPENSATION", "100000.00"],
    ["Towel Fee", "Missing towel fee", "COMPENSATION", "120000.00"],
    ["Vỡ ly thuỷ tinh", "Đền bù ly thuỷ tinh bị vỡ", "COMPENSATION", "80000.00"],
    ["Cleaning Penalty", "Excessive dirty room fee", "EXTRA_FEE", "400000.00"],
  ].map(([name, description, type, price]) => ({
    name,
    description,
    type,
    price,
  })),
);

export const SEED_SHIFTS = Object.freeze([
  {
    code: "MORNING",
    name: "Ca sáng",
    startTime: "06:00:00",
    endTime: "14:00:00",
  },
  {
    code: "AFTERNOON",
    name: "Ca chiều",
    startTime: "14:00:00",
    endTime: "22:00:00",
  },
  { code: "NIGHT", name: "Ca tối", startTime: "22:00:00", endTime: "06:00:00" },
  {
    code: "OFFICE",
    name: "Ca hành chính",
    startTime: "08:00:00",
    endTime: "17:00:00",
  },
]);

// Explicit test-facing aliases for the inventory mirrored from Java's
// ApplicationInitConfig. Importing this module remains side-effect free because
// runSeed() is guarded by the direct-entry check at the bottom of this file.
export const JAVA_SEED_ACCOUNTS = SEED_ACCOUNTS;
export const JAVA_SEED_AMENITIES = SEED_AMENITIES;
export const JAVA_SEED_ROOM_TYPES = SEED_ROOM_TYPES;
export const JAVA_SEED_SERVICES = SEED_SERVICES;
export const JAVA_SEED_SHIFTS = SEED_SHIFTS;

const money = (value) => new Prisma.Decimal(value);
const time = (value) => new Date(`1970-01-01T${value}.000Z`);

export function hotelDate(dayOffset = 0, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  const date = new Date(
    `${parts.year}-${parts.month}-${parts.day}T00:00:00.000Z`,
  );
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date;
}

function plusSixMonths(date) {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + 6);
  return result;
}

async function reconcileByName(model, name, data) {
  const existing = await model.findFirst({
    where: { name },
    select: { id: true },
  });
  return existing
    ? model.update({ where: { id: existing.id }, data })
    : model.create({ data: { name, ...data } });
}

async function seedPrincipals(client, passwordHashes) {
  for (const account of SEED_ACCOUNTS) {
    const passwordHash = passwordHashes.get(account.password);
    const isStaff = account.role !== "USER";
    const user = await client.user.upsert({
      where: { email: account.email },
      update: {
        fullName: account.fullName,
        passwordHash,
        type: isStaff ? "STAFF" : "CUSTOMER",
        isActive: true,
      },
      create: {
        fullName: account.fullName,
        email: account.email,
        passwordHash,
        type: isStaff ? "STAFF" : "CUSTOMER",
        isActive: true,
      },
    });
    if (isStaff) {
      await client.staff.upsert({
        where: { userId: user.id },
        update: {
          position: account.position,
          isAdmin: account.isAdmin === true,
        },
        create: {
          userId: user.id,
          position: account.position,
          isAdmin: account.isAdmin === true,
        },
      });
    } else {
      await client.customer.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id },
      });
    }
  }
}

async function seedCatalog(client) {
  const amenities = [];
  for (const amenity of SEED_AMENITIES) {
    amenities.push(
      await client.amenity.upsert({
        where: { code: amenity.code },
        update: { label: amenity.label },
        create: amenity,
      }),
    );
  }

  for (const definition of SEED_ROOM_TYPES) {
    const roomType = await reconcileByName(client.roomType, definition.name, {
      description: definition.description,
      capacity: definition.capacity,
      basePrice: money(definition.basePrice),
      isActive: true,
    });
    await client.roomTypeAmenity.deleteMany({
      where: { roomTypeId: roomType.id },
    });
    await client.roomTypeAmenity.createMany({
      data: amenities.slice(0, definition.amenityCount).map((amenity) => ({
        roomTypeId: roomType.id,
        amenityId: amenity.id,
      })),
    });
    for (const name of definition.rooms) {
      const existing = await client.room.findFirst({
        where: { name },
        select: { id: true },
      });
      const data = {
        roomTypeId: roomType.id,
        status: "VACANT_CLEAN",
        isActive: true,
      };
      if (existing)
        await client.room.update({ where: { id: existing.id }, data });
      else await client.room.create({ data: { name, ...data } });
    }
  }

  for (const service of SEED_SERVICES) {
    await reconcileByName(client.service, service.name, {
      description: service.description,
      price: money(service.price),
      type: service.type,
      isActive: true,
    });
  }
}

async function seedPromotions(client, now = new Date()) {
  const startDate = hotelDate(0, now);
  const endDate = plusSixMonths(startDate);
  const definitions = [
    {
      name: "Summer Auto Discount",
      description: "Auto 15% discount for invoice over 2,000,000 VND",
      discountType: "PERCENTAGE",
      discountValue: "15.00",
      minTotal: "2000000.00",
      maxDiscountAmount: "800000.00",
      priority: 1,
      quotaTotal: 100,
      stackable: true,
      autoApplied: true,
    },
    {
      name: "Weekend Auto Discount",
      description: "Auto 10% weekend discount for invoice over 1,500,000 VND",
      discountType: "PERCENTAGE",
      discountValue: "10.00",
      minTotal: "1500000.00",
      maxDiscountAmount: "500000.00",
      priority: 2,
      quotaTotal: 100,
      stackable: true,
      autoApplied: true,
    },
    ...Array.from({ length: 8 }, (_, index) => {
      const number = index + 1;
      return {
        name: `Promo Code ${number}`,
        code: `PROMO${number}`,
        description: `Promotion code number ${number}`,
        discountType: number % 2 === 0 ? "PERCENTAGE" : "FIXED_AMOUNT",
        discountValue: number % 2 === 0 ? "10.00" : "250000.00",
        minTotal: "1000000.00",
        maxDiscountAmount: "1000000.00",
        priority: number + 2,
        quotaTotal: 50,
        stackable: false,
        autoApplied: false,
      };
    }),
  ];
  for (const promotion of definitions) {
    const data = {
      description: promotion.description,
      code: promotion.code ?? null,
      discountType: promotion.discountType,
      discountValue: money(promotion.discountValue),
      startDate,
      endDate,
      active: true,
      autoApplied: promotion.autoApplied,
      priority: promotion.priority,
      stackable: promotion.stackable,
      quotaUsed: 0,
      quotaTotal: promotion.quotaTotal,
      scope: "INVOICE",
      minTotal: money(promotion.minTotal),
      maxDiscountAmount: money(promotion.maxDiscountAmount),
    };
    await reconcileByName(client.promotion, promotion.name, data);
  }
}

async function seedSchedule(client, now = new Date()) {
  const shifts = new Map();
  for (const shift of SEED_SHIFTS) {
    shifts.set(
      shift.code,
      await client.shift.upsert({
        where: { code: shift.code },
        update: {
          name: shift.name,
          startTime: time(shift.startTime),
          endTime: time(shift.endTime),
        },
        create: {
          code: shift.code,
          name: shift.name,
          startTime: time(shift.startTime),
          endTime: time(shift.endTime),
        },
      }),
    );
  }
  const assignments = [
    ["housekeeping@diamondsea.hotel.com", "MORNING", 0, "HOUSEKEEPING"],
    ["housekeeping@diamondsea.hotel.com", "AFTERNOON", 1, "HOUSEKEEPING"],
    ["reception@diamondsea.hotel.com", "OFFICE", 0, "RECEPTION"],
    ["reception@diamondsea.hotel.com", "NIGHT", 1, "RECEPTION"],
  ];
  for (const [email, shiftCode, offset, position] of assignments) {
    const user = await client.user.findUnique({
      where: { email },
      select: { staff: { select: { id: true } } },
    });
    const shift = shifts.get(shiftCode);
    const workDate = hotelDate(offset, now);
    await client.staffShiftAssignment.upsert({
      where: {
        staffId_shiftId_workDate: {
          staffId: user.staff.id,
          shiftId: shift.id,
          workDate,
        },
      },
      update: { position },
      create: { staffId: user.staff.id, shiftId: shift.id, workDate, position },
    });
  }
}

export async function verifyJavaSeed(client = prisma) {
  const emails = SEED_ACCOUNTS.map((account) => account.email);
  const roomNames = SEED_ROOM_TYPES.flatMap((roomType) => roomType.rooms);
  const [
    users,
    staff,
    customers,
    amenities,
    roomTypes,
    rooms,
    services,
    promotions,
    shifts,
    assignments,
    tasks,
    bookings,
    invoices,
    payments,
  ] = await Promise.all([
    client.user.count({ where: { email: { in: emails } } }),
    client.staff.count({ where: { user: { email: { in: emails } } } }),
    client.customer.count({ where: { user: { email: { in: emails } } } }),
    client.amenity.count({
      where: { code: { in: SEED_AMENITIES.map((item) => item.code) } },
    }),
    client.roomType.count({
      where: { name: { in: SEED_ROOM_TYPES.map((item) => item.name) } },
    }),
    client.room.count({ where: { name: { in: roomNames } } }),
    client.service.count({
      where: { name: { in: SEED_SERVICES.map((item) => item.name) } },
    }),
    client.promotion.count({
      where: {
        name: {
          in: [
            "Summer Auto Discount",
            "Weekend Auto Discount",
            ...Array.from(
              { length: 8 },
              (_, index) => `Promo Code ${index + 1}`,
            ),
          ],
        },
      },
    }),
    client.shift.count({
      where: { code: { in: SEED_SHIFTS.map((item) => item.code) } },
    }),
    client.staffShiftAssignment.count({
      where: { workDate: { in: [hotelDate(0), hotelDate(1)] } },
    }),
    client.housekeepingTask.count(),
    client.booking.count(),
    client.invoice.count(),
    client.payment.count(),
  ]);
  return {
    users,
    staff,
    customers,
    amenities,
    roomTypes,
    rooms,
    services,
    promotions,
    shifts,
    assignments,
    housekeepingTasks: tasks,
    bookings,
    invoices,
    payments,
  };
}

export async function runSeed(client = prisma, now = new Date()) {
  console.log("Aligning development seed with Java ApplicationInitConfig...");
  const passwordHashes = new Map(
    await Promise.all(
      ["admin", "123456"].map(async (password) => [
        password,
        await bcrypt.hash(password, 10),
      ]),
    ),
  );
  await client.$transaction((tx) => seedPrincipals(tx, passwordHashes));
  await client.$transaction((tx) => seedCatalog(tx));
  await client.$transaction((tx) => seedPromotions(tx, now));
  await client.$transaction((tx) => seedSchedule(tx, now));
  const summary = await verifyJavaSeed(client);
  console.log("Seed complete", summary);
  console.log(
    "Development accounts: admin@diamondsea.hotel.com / admin; all other seeded accounts / 123456",
  );
  return summary;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runSeed()
    .catch((error) => {
      console.error("Seed failed", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
