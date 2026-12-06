
const prisma = require("../prisma");
const cloudinary = require("../cloudinary");
const { uploadVideoToR2, deleteVideoFromR2 } = require("../r2");
const uploadImageToCloudinary = require("../uploadImageToCloudinary");

// ==========================================
// HELPER FUNCTIONS
// ==========================================

const parseNumber = (value, fallback = undefined) => {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

const parseBoolean = (value, fallback = false) => {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  return value === true || value === "true" || value === "1";
};

const parseJson = (value, fallback = null) => {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  if (typeof value !== "string") return value;

  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const parseKeywords = (value) => {
  const parsed = parseJson(value, value);

  if (Array.isArray(parsed)) {
    return parsed.map(String).filter(Boolean);
  }

  if (typeof parsed === "string" && parsed.trim()) {
    return [parsed.trim()];
  }

  return [];
};

const getCloudinaryPublicId = (imageUrl) => {
  if (!imageUrl) return null;

  try {
    const url = new URL(imageUrl);
    const uploadIndex = url.pathname.indexOf("/upload/");

    if (uploadIndex === -1) return null;

    let publicPath = url.pathname
      .slice(uploadIndex + 8)
      .replace(/^\/+/, "");

    publicPath = publicPath.replace(/^v\d+\//, "");

    return publicPath.replace(/\.[^/.]+$/, "");
  } catch {
    return null;
  }
};

const getImageMetadata = (body, type) => {
  const prefix = `image${type}`;

  return {
    imageTitle:
      body[`${prefix}Title`] ||
      body[`${prefix}ImageTitle`] ||
      null,

    altText:
      body[`${prefix}Alt`] ||
      body[`${prefix}AltText`] ||
      null,

    caption: body[`${prefix}Caption`] || null,

    description: body[`${prefix}Description`] || null,

    fileName:
      body[`${prefix}FileName`] ||
      body[`${prefix}Filename`] ||
      null,

    keywords: parseKeywords(body[`${prefix}Keywords`]),
  };
};

const getHouseData = (body, existing = null) => {
  const data = {};

  const stringFields = [
    "title",
    "houseType",
    "folder",
    "designStyle",
    "language",
    "status",
  ];

  const numberFields = [
    "length",
    "width",
    "lengthInches",
    "widthInches",
    "area",
    "foundation",
    "complete",
    "bedroom",
    "bathroom",
    "balcony",
    "kitchen",
    "livingRoom",
    "diningRoom",
    "stair",
  ];

  const booleanFields = [
    "garage",
    "terrace",
    "frontGarden",
    "backGarden",
    "swimmingPool",
    "lift",
    "servantRoom",
  ];

  for (const field of stringFields) {
    if (body[field] !== undefined && body[field] !== "") {
      data[field] = body[field];
    }
  }

  for (const field of numberFields) {
    if (body[field] !== undefined && body[field] !== "") {
      const number = parseNumber(body[field]);

      if (number !== undefined) {
        data[field] = number;
      }
    }
  }

  for (const field of booleanFields) {
    if (body[field] !== undefined) {
      data[field] = parseBoolean(body[field]);
    }
  }

  if (body.featured !== undefined) {
    data.isFeatured = parseBoolean(body.featured);
  }

  if (body.isFeatured !== undefined) {
    data.isFeatured = parseBoolean(body.isFeatured);
  }

  const rooms = parseJson(body.rooms);
  const features = parseJson(body.features);

  if (rooms && typeof rooms === "object") {
    const roomFields = [
      "bedroom",
      "bathroom",
      "balcony",
      "kitchen",
      "livingRoom",
      "diningRoom",
      "stair",
    ];

    for (const field of roomFields) {
      if (rooms[field] !== undefined) {
        const number = parseNumber(rooms[field]);

        if (number !== undefined) {
          data[field] = number;
        }
      }
    }
  }

  if (features && typeof features === "object") {
    const featureFields = [
      "garage",
      "terrace",
      "frontGarden",
      "backGarden",
      "swimmingPool",
      "lift",
      "servantRoom",
    ];

    for (const field of featureFields) {
      if (features[field] !== undefined) {
        data[field] = parseBoolean(features[field]);
      }
    }
  }

  if (existing) {
    return data;
  }

  data.foundation ??= 1;
  data.complete ??= 1;
  data.language ??= "bn";

  return data;
};

// ==========================================
// CREATE HOUSE
// ==========================================


exports.createHouse = async (req, res) => {
  try {
    const image3d = req.files?.image3d?.[0] || null;
    const image2d = req.files?.image2d?.[0] || null;
    const video = req.files?.video?.[0] || null;

    const data = getHouseData(req.body);

    if (!data.title || !data.houseType || !data.folder) {
      return res.status(400).json({
        success: false,
        message: "Title, House Type and Folder are required.",
      });
    }

    const images = [];

    // Upload 3D image
    if (image3d) {
      const image3dUrl = await uploadImageToCloudinary(image3d);

      images.push({
        type: "3d",
        image: image3dUrl,
        sortOrder: 1,
        ...getImageMetadata(req.body, "3d"),
      });

      data.image3d = image3dUrl;
    }

    // Upload 2D image
    if (image2d) {
      const image2dUrl = await uploadImageToCloudinary(image2d);

      images.push({
        type: "2d",
        image: image2dUrl,
        sortOrder: 2,
        ...getImageMetadata(req.body, "2d"),
      });

      data.image2d = image2dUrl;
    }

    // House keywords
    const keywords = parseKeywords(req.body.keywords);

    if (images.length > 0) {
      data.images = {
        create: images,
      };
    }

    if (keywords.length > 0) {
      data.keywords = {
        create: keywords.map((keyword) => ({
          language: data.language || "bn",
          keyword,
        })),
      };
    }

    // Upload video
    if (video) {
      data.videoUrl = await uploadVideoToR2(video);
    }

    // Save house in database
    const house = await prisma.house.create({
      data,
      include: {
        images: true,
        keywords: true,
      },
    });

    return res.status(201).json({
      success: true,
      message: "House Added Successfully",
      house,
    });
  } catch (error) {
    console.error("CREATE HOUSE ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "House Creation Failed",
      error: error.message,
    });
  }
};


// ==========================================
// GET ALL HOUSES
// ==========================================

exports.getAllHouses = async (req, res) => {
  console.log("GET ALL HOUSES RUNNING");

  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 15;
    const skip = (page - 1) * limit;

    if (req.query.home === "true") {
      const typeMap = [
        "1-story",
        "2-story",
        "3-story",
        "4-story",
        "Luxury",
        "Tin Shade",
      ];

      const houses = await Promise.all(
        typeMap.map((houseType) =>
          prisma.house.findFirst({
            where: {
              houseType,
            },
            orderBy: {
              id: "desc",
            },
            select: {
              id: true,
              title: true,
              houseType: true,
              folder: true,
              length: true,
              width: true,
              foundation: true,
              complete: true,
              images: {
                orderBy: {
                  sortOrder: "asc",
                },
                select: {
                  id: true,
                  type: true,
                  image: true,
                  sortOrder: true,
                },
              },
            },
          })
        )
      );

      res.setHeader("Cache-Control", "public, max-age=300");

      return res.json({
        success: true,
        houses: houses.filter(Boolean),
      });
    }

    const where = {};

    if (req.query.type) {
      const typeMap = {
        "1-story": "1-story",
        "2-story": "2-story",
        "3-story": "3-story",
        "4-story": "4-story",
        luxury: "Luxury",
        tinshade: "Tin Shade",
      };

      where.houseType = typeMap[req.query.type] || req.query.type;
    }

    const total = await prisma.house.count({
      where,
    });

    const houses = await prisma.house.findMany({
      where,
      skip,
      take: limit,
      orderBy: {
        id: "desc",
      },
      select: {
        id: true,
        title: true,
        houseType: true,
        folder: true,
        length: true,
        width: true,
        foundation: true,
        complete: true,
        status: true,
        isFeatured: true,
        images: {
          orderBy: {
            sortOrder: "asc",
          },
          select: {
            id: true,
            type: true,
            image: true,
            sortOrder: true,
            imageTitle: true,
            altText: true,
            caption: true,
            description: true,
            fileName: true,
            keywords: true,
          },
        },
      },
    });

    res.setHeader("Cache-Control", "public, max-age=300");

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      houses,
    });
  } catch (err) {
    console.error(err);

    return res.status(500).json({
      success: false,
      message: err.message,
      stack:
        process.env.NODE_ENV === "development"
          ? err.stack
          : undefined,
    });
  }
};

// ==========================================
// GET RELATED HOUSES
// ==========================================


exports.getRelatedHouses = async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid House ID",
      });
    }

    // Supported page variants
    const variants = {
      "3d": 0,
      "2d": 1,
      video: 2,
      estimate: 3,
    };

    const requestedVariant = String(
      req.query.variant || "3d"
    ).toLowerCase();

    const variantIndex =
      variants[requestedVariant] ?? variants["3d"];

    // Current house
    const currentHouse = await prisma.house.findUnique({
      where: { id },
      select: {
        id: true,
        houseType: true,
      },
    });

    if (!currentHouse) {
      return res.status(404).json({
        success: false,
        message: "House not found",
      });
    }

    const allTypes = [
      "1-story",
      "2-story",
      "3-story",
      "4-story",
      "Luxury",
      "Tin Shade",
    ];

    const otherTypes = allTypes.filter(
      (type) => type !== currentHouse.houseType
    );

    const houseSelect = {
      id: true,
      title: true,
      houseType: true,
      folder: true,
      length: true,
      width: true,
      foundation: true,
      complete: true,
      images: {
        orderBy: {
          sortOrder: "asc",
        },
        select: {
          id: true,
          type: true,
          image: true,
          sortOrder: true,
        },
      },
    };

    // Get rotated houses without repeating the same
    // latest houses on every post and page.
    const getRotatedHouses = async (
      where,
      take,
      rotationSeed
    ) => {
      const total = await prisma.house.count({
        where,
      });

      if (total === 0) return [];

      const offset = rotationSeed % total;

      const firstTake = Math.min(
        take,
        total - offset
      );

      const firstBatch = await prisma.house.findMany({
        where,
        orderBy: {
          id: "desc",
        },
        skip: offset,
        take: firstTake,
        select: houseSelect,
      });

      const remaining = Math.min(
        take - firstBatch.length,
        offset
      );

      if (remaining <= 0) {
        return firstBatch;
      }

      const secondBatch = await prisma.house.findMany({
        where,
        orderBy: {
          id: "desc",
        },
        take: remaining,
        select: houseSelect,
      });

      return [...firstBatch, ...secondBatch];
    };

    // Different posts and page types get different
    // deterministic rotation positions.
    const rotationSeed =
      id * 7 + variantIndex * 11;

    const [sameType, otherTypeResults] =
      await Promise.all([
        getRotatedHouses(
          {
            houseType: currentHouse.houseType,
            id: { not: id },
          },
          5,
          rotationSeed
        ),

        Promise.all(
          otherTypes.map((houseType, index) =>
            getRotatedHouses(
              { houseType },
              1,
              rotationSeed + (index + 1) * 13
            )
          )
        ),
      ]);

    const houses = [
      ...sameType,
      ...otherTypeResults.flat(),
    ];

    res.setHeader(
      "Cache-Control",
      "public, max-age=300, s-maxage=300, stale-while-revalidate=60"
    );

    return res.status(200).json({
      success: true,
      variant: requestedVariant,
      houses,
    });
  } catch (error) {
    console.error("GET RELATED HOUSES ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load related houses",
    });
  }
};


// ==========================================
// GET SINGLE HOUSE
// ==========================================

exports.getHouse = async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid House ID",
      });
    }

    const house = await prisma.house.findUnique({
      where: { id },
      include: {
        images: {
          orderBy: {
            sortOrder: "asc",
          },
        },
        keywords: {
          select: {
            language: true,
            keyword: true,
          },
        },
      },
    });

    if (!house) {
      return res.status(404).json({
        success: false,
        message: "House Not Found",
      });
    }

    res.setHeader(
      "Cache-Control",
      "public, max-age=300, s-maxage=300, stale-while-revalidate=60"
    );

    return res.status(200).json({
      success: true,
      house,
    });
  } catch (error) {
    console.error("GET HOUSE ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Server Error",
    });
  }
};

// ==========================================
// UPDATE HOUSE
// ==========================================

exports.updateHouse = async (req, res) => {
  console.log("========== UPDATE HIT ==========");
  console.log("FILES:", req.files);
  console.log("BODY:", req.body);

  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid House ID",
      });
    }

    const existingHouse = await prisma.house.findUnique({
      where: { id },
      include: {
        images: true,
        keywords: true,
      },
    });

    if (!existingHouse) {
      return res.status(404).json({
        success: false,
        message: "House Not Found",
      });
    }

    const updateData = getHouseData(req.body, existingHouse);
    const newVideo = req.files?.video?.[0] || null;

    const imageUpdates = [];

    for (const type of ["3d", "2d"]) {
      const fieldName = `image${type}`;
      const newFile = req.files?.[fieldName]?.[0];

      const oldImage = existingHouse.images.find(
        (img) => img.type === type
      );

      const metadata = getImageMetadata(req.body, type);

      if (oldImage && !newFile) {
        metadata.imageTitle ??= oldImage.imageTitle;
        metadata.altText ??= oldImage.altText;
        metadata.caption ??= oldImage.caption;
        metadata.description ??= oldImage.description;
        metadata.fileName ??= oldImage.fileName;

        metadata.keywords =
          metadata.keywords.length > 0
            ? metadata.keywords
            : oldImage.keywords;
      }

      if (newFile) {
        const imageUrl = await uploadImageToCloudinary(newFile);

        imageUpdates.push({
          type,
          oldImage,
          imageUrl,
          metadata,
        });

        updateData[fieldName] = imageUrl;
      } else if (oldImage) {
        const metadataKeys = [
          "imageTitle",
          "altText",
          "caption",
          "description",
          "fileName",
          "keywords",
        ];

        const metadataData = {};

        for (const key of metadataKeys) {
          const bodyKey = {
            imageTitle: [
              `${fieldName}Title`,
              `${fieldName}ImageTitle`,
            ],
            altText: [
              `${fieldName}Alt`,
              `${fieldName}AltText`,
            ],
            caption: [`${fieldName}Caption`],
            description: [`${fieldName}Description`],
            fileName: [
              `${fieldName}FileName`,
              `${fieldName}Filename`,
            ],
            keywords: [`${fieldName}Keywords`],
          }[key];

          const provided = bodyKey.some(
            (name) => req.body[name] !== undefined
          );

          if (provided) {
            metadataData[key] = metadata[key];
          }
        }

        if (Object.keys(metadataData).length) {
          await prisma.houseImage.update({
            where: { id: oldImage.id },
            data: metadataData,
          });
        }
      }
    }

    console.log("FILES:", req.files);

    if (newVideo) {
      console.log("VIDEO FOUND:", newVideo.originalname);

      updateData.videoUrl = await uploadVideoToR2(newVideo);

      console.log("UPLOAD SUCCESS:", updateData.videoUrl);
    }

    await prisma.house.update({
      where: { id },
      data: updateData,
    });

    if (newVideo && existingHouse.videoUrl) {
      try {
        await deleteVideoFromR2(existingHouse.videoUrl);
      } catch (error) {
        console.error("OLD VIDEO DELETE ERROR:", error);
      }
    }

    for (const item of imageUpdates) {
      const { type, oldImage, imageUrl, metadata } = item;

      if (oldImage) {
        const publicId = getCloudinaryPublicId(oldImage.image);

        if (publicId) {
          try {
            await cloudinary.uploader.destroy(publicId);
          } catch (error) {
            console.error("OLD IMAGE DELETE ERROR:", error);
          }
        }

        await prisma.houseImage.update({
          where: { id: oldImage.id },
          data: {
            image: imageUrl,
            ...metadata,
          },
        });
      } else {
        await prisma.houseImage.create({
          data: {
            houseId: id,
            type,
            image: imageUrl,
            sortOrder: type === "3d" ? 1 : 2,
            ...metadata,
          },
        });
      }
    }

    if (req.body.keywords !== undefined) {
      const keywords = parseKeywords(req.body.keywords);

      await prisma.$transaction([
        prisma.houseKeyword.deleteMany({
          where: { houseId: id },
        }),

        ...(keywords.length
          ? [
              prisma.houseKeyword.createMany({
                data: keywords.map((keyword) => ({
                  houseId: id,
                  language:
                    updateData.language ||
                    existingHouse.language ||
                    "bn",
                  keyword,
                })),
              }),
            ]
          : []),
      ]);
    }

    const house = await prisma.house.findUnique({
      where: { id },
      include: {
        images: {
          orderBy: {
            sortOrder: "asc",
          },
        },
        keywords: true,
      },
    });

    return res.json({
      success: true,
      message: "House Updated Successfully",
      house,
    });
  } catch (error) {
    console.error("UPDATE HOUSE ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "House Update Failed",
      error: error.message,
    });
  }
};

// ==========================================
// DELETE HOUSE
// ==========================================

exports.deleteHouse = async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid House ID",
      });
    }

    const house = await prisma.house.findUnique({
      where: { id },
      include: {
        images: true,
      },
    });

    if (!house) {
      return res.status(404).json({
        success: false,
        message: "House Not Found",
      });
    }

    if (house.videoUrl) {
      try {
        await deleteVideoFromR2(house.videoUrl);
      } catch (error) {
        console.error("R2 VIDEO DELETE ERROR:", error);
      }
    }

    for (const img of house.images) {
      const publicId = getCloudinaryPublicId(img.image);

      if (!publicId) continue;

      try {
        await cloudinary.uploader.destroy(publicId);
      } catch (error) {
        console.error("CLOUDINARY DELETE ERROR:", error);
      }
    }

    await prisma.house.delete({
      where: { id },
    });

    return res.json({
      success: true,
      message: "House Deleted Successfully",
    });
  } catch (error) {
    console.error("DELETE HOUSE ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "House Delete Failed",
    });
  }
};


// ==========================================
// SEARCH HELPERS
// Strict Relevance + Close Match + Multilingual
// ==========================================

// Convert Bengali, Devanagari, Arabic digits to English.
const convertSearchDigits = (value) => {
  const digitMaps = [
    ["০১২৩৪৫৬৭৮৯", "0123456789"],
    ["०१२३४५६७८९", "0123456789"],
    ["٠١٢٣٤٥٦٧٨٩", "0123456789"],
    ["۰۱۲۳۴۵۶۷۸۹", "0123456789"],
  ];

  let result = String(value ?? "");

  for (const [localDigits, englishDigits] of digitMaps) {
    result = result.replace(/[০-৯०-९٠-٩۰-۹]/g, (digit) => {
      const index = localDigits.indexOf(digit);
      return index >= 0 ? englishDigits[index] : digit;
    });
  }

  return result;
};

const normalizeSearchText = (value) =>
  convertSearchDigits(value)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[×*]/g, " x ")
    .replace(/\b(feet|foot|ft|meters|meter|metres|metre)\b/g, " ")
    .replace(/\bby\b/g, " x ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const compactSearchText = (value) =>
  normalizeSearchText(value).replace(/\s+/g, "");

// ==========================================
// STORY QUERY NORMALIZATION
// ==========================================

const normalizeStoryQuery = (value) => {
  let text = normalizeSearchText(value);

  const numberWords = {
    one: "1",
    first: "1",
    two: "2",
    second: "2",
    three: "3",
    third: "3",
    four: "4",
    fourth: "4",
  };

  for (const [word, number] of Object.entries(numberWords)) {
    text = text.replace(
      new RegExp(`\\b${word}\\b`, "g"),
      number
    );
  }

  const patterns = [
    /\b([1-4])\s*(story|stories|storey|storeys|floor|floors)\b/,
    /\b(story|stories|storey|storeys|floor|floors)\s*([1-4])\b/,
    /([1-4])\s*(tola|তলা|তলার|তলায়|मंजिल|मंजिला|मंज़िल|मंज़िला|طابق|طوابق|دور|ادوار|piso|pisos|planta|plantas)/,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match) {
      const number = match[1] || match[2];

      if (/^[1-4]$/.test(number)) {
        return `${number} story`;
      }
    }
  }

  return text;
};

// ==========================================
// ROOM QUERY DETECTION
// ==========================================

const parseRoomQuery = (query) => {
  const text = normalizeSearchText(query);

  const roomTerms = [
    "bedroom",
    "bedrooms",
    "bed room",
    "bed rooms",
    "bed",
    "room",
    "rooms",
    "শয়নকক্ষ",
    "শয়নকক্ষ",
    "বেডরুম",
    "বেড রুম",
    "রুম",
    "কক্ষ",
    "कमरा",
    "कमरे",
    "बेडरूम",
    "غرفة",
    "غرف",
    "غرفه",
    "dormitorio",
    "dormitorios",
    "habitacion",
    "habitaciones",
  ];

  const numberMatch = text.match(/\b([0-9]+)\b/);

  if (!numberMatch) return null;

  const hasRoomTerm = roomTerms.some((term) =>
    text.includes(term)
  );

  if (!hasRoomTerm) return null;

  const number = Number(numberMatch[1]);

  if (!Number.isInteger(number) || number < 0 || number > 30) {
    return null;
  }

  return {
    number,
    type: "bedroom",
  };
};

// ==========================================
// LEVENSHTEIN DISTANCE
// ==========================================

const searchLevenshtein = (a, b) => {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const row = Array.from(
    { length: b.length + 1 },
    (_, index) => index
  );

  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;

    for (let j = 1; j <= b.length; j++) {
      const current = row[j];

      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1)
      );

      previous = current;
    }
  }

  return row[b.length];
};

// Fuzzy matching is intentionally strict.
// Short words and numbers are never fuzzy matched.
const searchFuzzyWordMatch = (queryWord, targetWord) => {
  if (!queryWord || !targetWord) return false;

  if (queryWord === targetWord) return true;

  if (queryWord.length < 4 || targetWord.length < 4) {
    return false;
  }

  const maxDistance = queryWord.length >= 8 ? 2 : 1;

  return (
    Math.abs(queryWord.length - targetWord.length) <= maxDistance &&
    searchLevenshtein(queryWord, targetWord) <= maxDistance
  );
};

// Every query word must match for a fuzzy phrase match.
const searchFuzzyMatch = (query, target) => {
  const queryWords = normalizeSearchText(query)
    .split(/\s+/)
    .filter(Boolean);

  const targetWords = normalizeSearchText(target)
    .split(/\s+/)
    .filter(Boolean);

  if (!queryWords.length || !targetWords.length) {
    return false;
  }

  return queryWords.every((word) =>
    targetWords.some((targetWord) =>
      searchFuzzyWordMatch(word, targetWord)
    )
  );
};

// ==========================================
// SEARCH TEXT MATCHING
// ==========================================

const getSearchMatch = (query, target) => {
  const normalizedQuery = normalizeSearchText(query);
  const normalizedTarget = normalizeSearchText(target);

  if (!normalizedQuery || !normalizedTarget) {
    return 0;
  }

  // Exact phrase.
  if (normalizedTarget === normalizedQuery) {
    return 4;
  }

  // Exact phrase inside a field.
  if (normalizedTarget.includes(normalizedQuery)) {
    return 3;
  }

  const queryWords = normalizedQuery.split(/\s+/).filter(Boolean);
  const targetWords = normalizedTarget.split(/\s+/).filter(Boolean);

  if (!queryWords.length || !targetWords.length) {
    return 0;
  }

  // Every query word must match.
  const matchedWords = queryWords.filter((word) =>
    targetWords.some((targetWord) => {
      if (word === targetWord) return true;

      // Do not partially match short words or numbers.
      if (/^\d+$/.test(word) || word.length < 3) {
        return false;
      }

      return (
        targetWord.startsWith(word) ||
        searchFuzzyWordMatch(word, targetWord)
      );
    })
  );

  const ratio = matchedWords.length / queryWords.length;

  if (ratio === 1) {
    return 2;
  }

  // Partial matching is allowed only when most words match.
  if (ratio >= 0.75 && queryWords.length >= 2) {
    return 1;
  }

  return 0;
};

// ==========================================
// SEARCH HOUSES
// Exact results first, close results later.
// ==========================================

exports.searchHouses = async (req, res) => {
  try {
    const rawQuery = String(req.query.q || "").trim();

    const requestedLanguage = String(
      req.query.lang || "en"
    ).toLowerCase();

    if (!rawQuery) {
      return res.json({
        success: true,
        houses: [],
      });
    }

    const requestedPage = Number(req.query.page);
    const requestedLimit = Number(req.query.limit);

    const page =
      Number.isFinite(requestedPage) && requestedPage > 0
        ? Math.floor(requestedPage)
        : 1;

    const limit =
      Number.isFinite(requestedLimit) && requestedLimit > 0
        ? Math.min(100, Math.floor(requestedLimit))
        : 20;

    const normalizedQuery = normalizeStoryQuery(rawQuery);
    const compactQuery = compactSearchText(normalizedQuery);

    const queryTokens = normalizedQuery
      .split(/\s+/)
      .filter(Boolean);

    // Detect specific room searches like:
    // 1 room, 2 bedroom, 3 bedrooms.
    const roomQuery = parseRoomQuery(rawQuery);

    // Detect story searches like:
    // 1 story, 2 floor, ৩ তলা.
    const storyMatch = normalizedQuery.match(
      /^([1-4])\s*story$/
    );

    // ==========================================
    // LOAD PUBLISHED HOUSES
    // ==========================================

    const houses = await prisma.house.findMany({
      where: {
        status: "Published",
      },
      select: {
        id: true,
        title: true,
        houseType: true,
        folder: true,
        length: true,
        width: true,
        foundation: true,
        complete: true,

        bedroom: true,
        bathroom: true,
        balcony: true,
        kitchen: true,
        livingRoom: true,
        diningRoom: true,
        stair: true,

        garage: true,
        terrace: true,
        frontGarden: true,
        backGarden: true,
        swimmingPool: true,
        lift: true,
        servantRoom: true,

        keywords: {
          select: {
            keyword: true,
            language: true,
          },
        },

        images: {
          select: {
            type: true,
            image: true,
            altText: true,
            caption: true,
            description: true,
            fileName: true,
            imageTitle: true,
            keywords: true,
          },
        },
      },
    });

    // ==========================================
    // BUILD SEARCHABLE FIELDS
    // ==========================================

    const scored = houses
      .map((house) => {
        const fields = [];

        const addField = (value, weight, category = "general") => {
          if (
            value === null ||
            value === undefined ||
            value === ""
          ) {
            return;
          }

          fields.push({
            value: normalizeSearchText(value),
            weight,
            category,
          });
        };

        // Main house identity.
        addField(house.title, 100, "title");
        addField(house.houseType, 90, "type");

        // Folder is searchable, but has low priority.
        addField(house.folder, 15, "folder");

        // Dimensions.
        addField(house.length, 20);
        addField(house.width, 20);

        addField(
          `${house.length} x ${house.width}`,
          70,
          "dimension"
        );

        addField(
          `${house.width} x ${house.length}`,
          70,
          "dimension"
        );

        // Room information.
        addField(house.bedroom, 100, "bedroom");
        addField(house.bathroom, 75, "bathroom");
        addField(house.balcony, 60, "balcony");
        addField(house.kitchen, 55, "kitchen");
        addField(house.livingRoom, 55, "livingRoom");
        addField(house.diningRoom, 55, "diningRoom");
        addField(house.stair, 45, "stair");

        // Feature names.
        if (house.garage) addField("garage", 35);
        if (house.terrace) addField("terrace", 35);
        if (house.frontGarden) addField("front garden", 35);
        if (house.backGarden) addField("back garden", 35);
        if (house.swimmingPool) addField("swimming pool", 35);
        if (house.lift) addField("lift elevator", 35);
        if (house.servantRoom) addField("servant room", 35);

        // SEO keywords.
        for (const item of house.keywords || []) {
          addField(
            item.keyword,
            item.language?.toLowerCase() === requestedLanguage
              ? 65
              : 45,
            "keyword"
          );
        }

        // Image metadata.
        for (const image of house.images || []) {
          addField(image.imageTitle, 35);
          addField(image.altText, 30);
          addField(image.caption, 25);
          addField(image.description, 20);
          addField(image.fileName, 10);

          for (const keyword of image.keywords || []) {
            addField(keyword, 25);
          }
        }

        let score = 0;
        let relevanceTier = 0;

        // ==========================================
        // SPECIAL SEARCH: BEDROOM COUNT
        // ==========================================

        if (roomQuery) {
          const bedroomCount = Number(house.bedroom);

          if (!Number.isFinite(bedroomCount)) {
            return null;
          }

          const difference = Math.abs(
            bedroomCount - roomQuery.number
          );

          // Exact bedroom count.
          if (difference === 0) {
            relevanceTier = 4;
            score = 10000;
          }
          // Close bedroom count: only one room difference.
          else if (difference === 1) {
            relevanceTier = 2;
            score = 1000 - difference * 100;
          }
          // Far bedroom counts are excluded.
          else {
            return null;
          }

          // Matching title or SEO keywords gives a small bonus.
          for (const field of fields) {
            if (
              field.category === "title" ||
              field.category === "keyword"
            ) {
              const match = getSearchMatch(
                normalizedQuery,
                field.value
              );

              if (match >= 3) {
                score += 20;
              }
            }
          }

          return {
            ...house,
            score,
            relevanceTier,
          };
        }

        // ==========================================
        // SPECIAL SEARCH: STORY / FLOOR COUNT
        // Category is based only on houseType.
        // ==========================================

        if (storyMatch) {
          const expectedType = `${storyMatch[1]}story`;

          const actualType = compactSearchText(
            house.houseType
          );

          if (actualType !== expectedType) {
            return null;
          }

          relevanceTier = 4;
          score = 10000;

          return {
            ...house,
            score,
            relevanceTier,
          };
        }

        // ==========================================
        // GENERAL SEARCH
        // ==========================================

        let bestFieldScore = 0;
        let matchedFieldCount = 0;

        for (const field of fields) {
          if (!field.value) continue;

          const match = getSearchMatch(
            normalizedQuery,
            field.value
          );

          if (match === 0) continue;

          matchedFieldCount++;

          let fieldScore = match * field.weight;

          if (
            field.category === "title" &&
            match >= 3
          ) {
            fieldScore += 200;
          }

          if (
            field.category === "type" &&
            match >= 3
          ) {
            fieldScore += 150;
          }

          if (
            field.category === "keyword" &&
            match >= 3 &&
            fields.length
          ) {
            fieldScore += 30;
          }

          bestFieldScore = Math.max(
            bestFieldScore,
            fieldScore
          );

          score += fieldScore;
        }

        // ==========================================
        // ALL QUERY WORDS MUST BE RELEVANT
        // ==========================================

        let matchedTokens = 0;

        for (const token of queryTokens) {
          // Numbers are not matched against random fields.
          if (/^\d+$/.test(token)) {
            continue;
          }

          const found = fields.some((field) => {
            const words = field.value.split(/\s+/);

            return words.some((word) => {
              if (word === token) return true;

              if (token.length < 3) return false;

              return (
                word.startsWith(token) ||
                searchFuzzyWordMatch(token, word)
              );
            });
          });

          if (found) matchedTokens++;
        }

        const searchableTokens = queryTokens.filter(
          (token) => !/^\d+$/.test(token)
        ).length;

        const tokenRatio =
          searchableTokens > 0
            ? matchedTokens / searchableTokens
            : 0;

        // Reject unrelated results.
        if (searchableTokens > 1 && tokenRatio < 0.75) {
          return null;
        }

        if (searchableTokens === 1 && matchedTokens === 0) {
          return null;
        }

        // Exact phrase match.
        const exactPhraseMatch = fields.some(
          (field) =>
            field.value === normalizedQuery
        );

        const containsPhraseMatch = fields.some(
          (field) =>
            field.value.includes(normalizedQuery)
        );

        if (exactPhraseMatch) {
          relevanceTier = 4;
          score += 500;
        } else if (containsPhraseMatch) {
          relevanceTier = 3;
          score += 250;
        } else if (tokenRatio === 1) {
          relevanceTier = 2;
          score += 100;
        } else if (tokenRatio >= 0.75) {
          relevanceTier = 1;
          score += 20;
        }

        // No meaningful match means no result.
        if (matchedFieldCount === 0) {
          return null;
        }

        // Selected language keyword preference.
        if (
          house.keywords?.some(
            (item) =>
              item.language?.toLowerCase() === requestedLanguage &&
              getSearchMatch(normalizedQuery, item.keyword) >= 3
          )
        ) {
          score += 40;
        }

        return {
          ...house,
          score,
          relevanceTier,
          bestFieldScore,
        };
      })
      .filter(Boolean)
      .filter((house) => house.score > 0)
      .sort((a, b) => {
        // First: relevance group.
        if (b.relevanceTier !== a.relevanceTier) {
          return b.relevanceTier - a.relevanceTier;
        }

        // Second: relevance score.
        if (b.score !== a.score) {
          return b.score - a.score;
        }

        // Third: newest house.
        return b.id - a.id;
      });

    // ==========================================
    // PAGINATION
    // ==========================================

    const total = scored.length;
    const totalPages = Math.ceil(total / limit);
    const start = (page - 1) * limit;

    const results = scored.slice(start, start + limit);

    // ==========================================
    // RESPONSE
    // ==========================================

    const finalHouses = results.map((house) => ({
      id: house.id,
      title: house.title,
      houseType: house.houseType,
      folder: house.folder,
      length: house.length,
      width: house.width,
      foundation: house.foundation,
      complete: house.complete,

      images: (house.images || []).map((image) => ({
        type: image.type,
        image: image.image,
      })),
    }));

    res.setHeader(
      "Cache-Control",
      "public, max-age=30, s-maxage=30"
    );

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages,
      houses: finalHouses,
    });
  } catch (error) {
    console.error("SEARCH HOUSES ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Search Failed",
    });
  }
};
